import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import {
  verifyRazorpaySignature,
  fetchAndVerifyRazorpayPayment,
  getRazorpayConfig,
} from '@/lib/server/razorpay';
import {
  RAZORPAY_BINDING_COOKIE_NAME,
  computeCartHash,
  computeShippingAddressHash,
  verifyRazorpayOrderBinding,
} from '@/lib/server/razorpay-binding';
import { calculateAuthoritativeCartTotals } from '@/lib/server/checkout-pricing';
import {
  parseCheckoutPayload,
  placeStorefrontOrder,
  StorefrontOrderError,
} from '@/lib/storefront/orders';
import {
  ORDER_ACCESS_COOKIE_MAX_AGE,
  ORDER_ACCESS_COOKIE_NAME,
  ORDER_ACCESS_COOKIE_PATH,
} from '@/lib/storefront/order-access';
import { getAuthenticatedCustomer, loadCustomerOrders, persistShippingAddressToCustomer } from '@/lib/server/customer';
import { getSupabaseAdmin } from '@/lib/server/supabase-admin';
import { resolveIdempotentPaymentOrder, rollbackFailedPaidOrder } from '@/lib/server/payment-idempotency';
import type { WholesaleBuyerContext } from '@/lib/storefront/coupons';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
    }

    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      checkout,
    } = body || {};

    if (!razorpay_order_id || !razorpay_payment_id) {
      return NextResponse.json(
        { error: 'Missing Razorpay order ID or payment ID.' },
        { status: 400 }
      );
    }

    if (!checkout) {
      return NextResponse.json(
        { error: 'Missing checkout order data.' },
        { status: 400 }
      );
    }

    // Step 1: Parse and validate checkout payload
    const parsedPayload = parseCheckoutPayload(checkout);

    // Step 2: Get authenticated buyer context for wholesale validation
    let buyerContext: WholesaleBuyerContext | undefined;
    let customerId: string | null = null;
    try {
      const { customer: authCust } = await getAuthenticatedCustomer(request);
      if (authCust) {
        customerId = authCust.id;
        let orderCount = 0;
        try {
          const pastOrders = await loadCustomerOrders(authCust.id, authCust.email);
          const completedOrders = (pastOrders || []).filter((o: any) => {
            const st = (o.status || '').toLowerCase();
            return st !== 'cancelled' && st !== 'refunded';
          });
          orderCount = completedOrders.length;
        } catch (e) {
          console.warn('Could not load customer order count:', e);
        }

        buyerContext = {
          isWholesaleApproved: authCust.b2bStatus === 'APPROVED',
          businessName: authCust.businessName || undefined,
          email: authCust.email || undefined,
          userId: authCust.id,
          orderCount,
          isVerifiedBuyer: orderCount >= 3,
        };
      } else {
        buyerContext = {
          isWholesaleApproved: false,
          orderCount: 0,
          isVerifiedBuyer: false,
        };
      }
    } catch {
      // Guest or anonymous
    }

    // Step 3: Authoritatively calculate order totals on the server
    const totals = await calculateAuthoritativeCartTotals({
      items: parsedPayload.items,
      shippingSpeed: parsedPayload.shippingSpeed,
      couponCode: parsedPayload.couponCode,
      buyerContext,
    });

    // Step 3b: Verify Razorpay order binding to cart, amount, currency, customer, address & coupon
    const cookieStore = await cookies();
    const bindingCookie = cookieStore.get(RAZORPAY_BINDING_COOKIE_NAME)?.value;
    const bindingCheck = verifyRazorpayOrderBinding(bindingCookie, {
      razorpayOrderId: razorpay_order_id,
      cartHash: computeCartHash({
        items: totals.lineItems,
        shippingSpeed: parsedPayload.shippingSpeed,
        couponCode: totals.appliedCoupon,
      }),
      amountInPaise: totals.amountInPaise,
      currency: 'INR',
      customerId,
      shippingAddressHash: computeShippingAddressHash(parsedPayload.shippingAddress),
      couponCode: totals.appliedCoupon,
    });

    if (!bindingCheck.ok) {
      return NextResponse.json(
        { error: bindingCheck.reason },
        { status: 400 }
      );
    }

    // Step 4: Cryptographic HMAC-SHA256 signature verification
    const isValidSignature = verifyRazorpaySignature({
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature: razorpay_signature || '',
    });

    if (!isValidSignature) {
      console.error('Tampering alert: Razorpay signature verification failed for order', razorpay_order_id);
      return NextResponse.json(
        { error: 'Payment signature verification failed. Potential payment tampering detected.' },
        { status: 400 }
      );
    }

    // Step 5: Direct Razorpay API verification (checks status, order_id, and amount)
    let verifiedPayment: any;
    try {
      verifiedPayment = await fetchAndVerifyRazorpayPayment({
        razorpay_payment_id,
        expected_order_id: razorpay_order_id,
        expected_amount_in_paise: totals.amountInPaise,
      });
    } catch (paymentErr: any) {
      console.error('Razorpay payment validation failed:', paymentErr);
      return NextResponse.json(
        { error: paymentErr?.message || 'Payment could not be verified with Razorpay.' },
        { status: 400 }
      );
    }

    // Step 6: Anti-replay & idempotent retry check
    const supabaseAdmin = getSupabaseAdmin();
    const idempotency = await resolveIdempotentPaymentOrder(
      supabaseAdmin,
      razorpay_payment_id,
      customerId,
      razorpay_order_id
    );

    if (idempotency.kind === 'idempotent') {
      return NextResponse.json(
        { success: true, idempotent: true, order: idempotency.order },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    if (idempotency.kind === 'conflict') {
      console.error('Duplicate payment reuse attempt:', razorpay_payment_id);
      return NextResponse.json(
        { error: 'This payment transaction has already been recorded for an existing order.' },
        { status: 409 }
      );
    }

    // Step 6b: Ensure this razorpay_order_id has not already been consumed by a prior payment
    const { data: consumedOrderPayment } = await supabaseAdmin
      .from('ecommerce_payments')
      .select('id, providerPaymentId')
      .eq('metadata->>razorpay_order_id', razorpay_order_id)
      .maybeSingle();

    if (consumedOrderPayment && consumedOrderPayment.providerPaymentId !== razorpay_payment_id) {
      return NextResponse.json(
        { error: 'This Razorpay order has already been consumed.' },
        { status: 409 }
      );
    }

    // Step 7: Place order into database with PAID status
    const placement = await placeStorefrontOrder({
      ...parsedPayload,
      paymentMethod:
        verifiedPayment?.method === 'upi'
          ? 'UPI'
          : verifiedPayment?.method === 'card'
          ? 'Card'
          : verifiedPayment?.method === 'netbanking'
          ? 'Net banking'
          : 'Card',
    });

    // Step 8: Update order row with paymentStatus: 'PAID' and Razorpay metadata
    const carrier = parsedPayload.shippingSpeed === 'exp' ? 'Blue Dart Air Express' : 'Delhivery Priority Express';
    const trackingNum = `CX-EXP-${Math.floor(100000 + Math.random() * 900000)}`;
    const estimatedDelivery = parsedPayload.shippingSpeed === 'exp' ? 'Within 48 hours' : 'Within 3-4 days';
    const now = new Date().toISOString();

    const { data: orderRow } = await supabaseAdmin
      .from('ecommerce_orders')
      .select('id, storeId, factoryId, shippingAddressSnapshot, customerSnapshot')
      .eq('orderNumber', placement.order.orderNumber)
      .maybeSingle();

    if (!orderRow) {
      return NextResponse.json(
        { error: 'Order record could not be loaded after placement.' },
        { status: 500 }
      );
    }

    const existingCustomerSnap =
      orderRow.customerSnapshot && typeof orderRow.customerSnapshot === 'object'
        ? (orderRow.customerSnapshot as Record<string, unknown>)
        : {};
    const resolvedPaymentLabel =
      verifiedPayment?.method === 'upi'
        ? 'UPI'
        : verifiedPayment?.method === 'card'
        ? 'Card'
        : verifiedPayment?.method === 'netbanking'
        ? 'Net banking'
        : 'Razorpay';

    const orderUpdate: Record<string, any> = {
      paymentStatus: 'PAID',
      status: 'CONFIRMED',
      subtotal: totals.subtotal,
      discountAmount: totals.couponDiscount,
      shippingAmount: totals.shippingCost,
      totalAmount: totals.finalTotal,
      customerSnapshot: {
        ...existingCustomerSnap,
        paymentMethod: resolvedPaymentLabel,
      },
      updatedAt: now,
    };

    if (customerId) {
      orderUpdate.customerId = customerId;
    }

    const { error: orderUpdateErr } = await supabaseAdmin
      .from('ecommerce_orders')
      .update(orderUpdate)
      .eq('id', orderRow.id);

    if (orderUpdateErr) {
      await rollbackFailedPaidOrder(supabaseAdmin, {
        orderId: orderRow.id,
        storeId: orderRow.storeId,
        couponCode: totals.appliedCoupon,
      });
      return NextResponse.json(
        { error: 'Failed to finalize paid order status.' },
        { status: 500 }
      );
    }

    // Remove placeholder PENDING payment row created by place_ecommerce_order RPC so only the verified Razorpay CAPTURED payment remains
    await supabaseAdmin
      .from('ecommerce_payments')
      .delete()
      .eq('orderId', orderRow.id)
      .eq('provider', 'STOREFRONT')
      .eq('status', 'PENDING');

    // Record payment transaction atomically; abort and rollback order + coupon usage on duplicate payment replay
    const { error: payErr } = await supabaseAdmin.from('ecommerce_payments').insert({
      id: `pay_${crypto.randomUUID().replace(/-/g, '')}`,
      orderId: orderRow.id,
      storeId: orderRow.storeId,
      factoryId: orderRow.factoryId,
      provider: 'razorpay',
      providerPaymentId: razorpay_payment_id,
      method: verifiedPayment?.method || 'razorpay',
      status: 'CAPTURED',
      amount: totals.amountInPaise / 100,
      currency: 'INR',
      metadata: {
        razorpay_order_id,
        razorpay_payment_id,
        payment_method: verifiedPayment?.method || 'razorpay',
        paid_amount_in_paise: totals.amountInPaise,
        paid_at: now,
      },
      paidAt: now,
      createdAt: now,
      updatedAt: now,
    });

    if (payErr) {
      console.error('Payment record insert failed (possible replay race):', payErr);
      await rollbackFailedPaidOrder(supabaseAdmin, {
        orderId: orderRow.id,
        storeId: orderRow.storeId,
        couponCode: totals.appliedCoupon,
      });
      const retry = await resolveIdempotentPaymentOrder(
        supabaseAdmin,
        razorpay_payment_id,
        customerId,
        razorpay_order_id
      );
      if (retry.kind === 'idempotent') {
        return NextResponse.json(
          { success: true, idempotent: true, order: retry.order },
          { status: 200, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      return NextResponse.json(
        { error: 'This payment transaction has already been recorded for an existing order.' },
        { status: 409 }
      );
    }

    // Create shipment tracking record
    const { error: shipErr } = await supabaseAdmin.from('ecommerce_shipments').insert({
      id: `ship_${crypto.randomUUID().replace(/-/g, '')}`,
      orderId: orderRow.id,
      storeId: orderRow.storeId,
      factoryId: orderRow.factoryId,
      shipmentNumber: `SHP-${placement.order.orderNumber}`,
      status: 'CONFIRMED',
      carrier,
      trackingNumber: trackingNum,
      shippingAddressSnapshot: orderRow.shippingAddressSnapshot || parsedPayload.shippingAddress,
      metadata: { estimatedDelivery },
      createdAt: now,
      updatedAt: now,
    });
    if (shipErr) {
      console.error('Shipment insert failed:', shipErr);
    }

    // Auto-persist delivery address ONLY for authenticated customers
    if (customerId) {
      try {
        const shippingSnap = orderRow.shippingAddressSnapshot || parsedPayload.shippingAddress;
        await persistShippingAddressToCustomer({
          customerId,
          recipientName: shippingSnap?.name || parsedPayload.customer?.name,
          phone: shippingSnap?.phone || parsedPayload.customer?.phone,
          addressLine1: shippingSnap?.addressLine1 || '',
          addressLine2: shippingSnap?.addressLine2 || null,
          city: shippingSnap?.city || 'Delhi',
          state: shippingSnap?.state || 'Delhi',
          postalCode: shippingSnap?.postalCode || '',
          country: shippingSnap?.country || 'India',
        });
      } catch (addrErr) {
        console.warn('Failed to auto-persist address after online payment:', addrErr);
      }
    }

    // Step 9: Return response with secure order access cookie
    const response = NextResponse.json(
      {
        success: true,
        order: {
          ...placement.order,
          paymentStatus: 'PAID',
          status: 'CONFIRMED',
        },
        carrier,
        trackingNumber: trackingNum,
        estimatedDelivery,
      },
      {
        status: 201,
        headers: { 'Cache-Control': 'no-store' },
      }
    );

    response.cookies.set({
      name: ORDER_ACCESS_COOKIE_NAME,
      value: placement.orderAccessToken,
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: ORDER_ACCESS_COOKIE_PATH,
      maxAge: ORDER_ACCESS_COOKIE_MAX_AGE,
    });

    // Mark Razorpay order binding cookie consumed
    response.cookies.set({
      name: RAZORPAY_BINDING_COOKIE_NAME,
      value: '',
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 0,
    });

    return response;
  } catch (error: any) {
    if (error instanceof StorefrontOrderError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Failed to verify payment and place order:', error);
    return NextResponse.json(
      { error: error?.message || 'Payment verification failed.' },
      { status: 500 }
    );
  }
}