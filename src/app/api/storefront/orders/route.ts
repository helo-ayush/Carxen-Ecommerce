import { NextResponse } from 'next/server';
import {
  MAX_CHECKOUT_BODY_BYTES,
  parseCheckoutPayload,
  placeStorefrontOrder,
  StorefrontOrderError,
} from '@/lib/storefront/orders';
import {
  ORDER_ACCESS_COOKIE_MAX_AGE,
  ORDER_ACCESS_COOKIE_NAME,
  ORDER_ACCESS_COOKIE_PATH,
} from '@/lib/storefront/order-access';

export const dynamic = 'force-dynamic';

function errorResponse(message: string, status: number) {
  return NextResponse.json(
    { error: message },
    {
      status,
      headers: { 'Cache-Control': 'no-store' },
    },
  );
}

export async function POST(request: Request) {
  const contentLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_CHECKOUT_BODY_BYTES) {
    return errorResponse('The checkout payload is too large.', 413);
  }

  let rawBody: string;

  try {
    rawBody = await request.text();
  } catch {
    return errorResponse('The checkout payload could not be read.', 400);
  }

  if (new TextEncoder().encode(rawBody).byteLength > MAX_CHECKOUT_BODY_BYTES) {
    return errorResponse('The checkout payload is too large.', 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return errorResponse('Checkout payload must be valid JSON.', 400);
  }

  try {
    const payload = parseCheckoutPayload(body);
    if (payload.paymentMethod !== 'Cash on delivery') {
      return errorResponse('Online payments must be verified through Razorpay checkout.', 400);
    }
    const placement = await placeStorefrontOrder(payload);
    let finalOrderSnapshot: typeof placement.order & {
      carrier?: string;
      trackingNumber?: string;
      estimatedDelivery?: string;
    } = placement.order;

    try {
      const { getSupabaseAdmin } = await import('@/lib/server/supabase-admin');
      const { getAuthenticatedCustomer, persistShippingAddressToCustomer } = await import('@/lib/server/customer');
      const { calculateAuthoritativeCartTotals } = await import('@/lib/server/checkout-pricing');
      const supabaseAdmin = getSupabaseAdmin();

      const { customer } = await getAuthenticatedCustomer(request);
      const customerId = customer?.id || null;

      let authoritativeTotals: Awaited<ReturnType<typeof calculateAuthoritativeCartTotals>> | null = null;
      try {
        authoritativeTotals = await calculateAuthoritativeCartTotals({
          items: payload.items,
          shippingSpeed: payload.shippingSpeed,
          paymentMethod: 'cod',
          couponCode: payload.couponCode,
          buyerContext: {
            isWholesaleApproved: customer?.b2bStatus === 'APPROVED',
            businessName: customer?.businessName || null,
            tradeName: customer?.tradeName || null,
            email: customer?.email || payload.customer.email || null,
            userId: customerId,
            isVerifiedBuyer: Boolean(customerId),
          },
        });
      } catch (totErr) {
        console.warn('Could not recompute authoritative COD totals:', totErr);
      }

      const { data: orderRow } = await supabaseAdmin
        .from('ecommerce_orders')
        .select('id, storeId, factoryId, shippingAddressSnapshot, customerSnapshot')
        .eq('orderNumber', placement.order.orderNumber)
        .maybeSingle();

      if (orderRow) {
        const now = new Date().toISOString();
        const existingCustomerSnap =
          orderRow.customerSnapshot && typeof orderRow.customerSnapshot === 'object'
            ? (orderRow.customerSnapshot as Record<string, unknown>)
            : {};

        const orderPatch: Record<string, unknown> = {
          paymentStatus: 'COD',
          customerSnapshot: {
            ...existingCustomerSnap,
            paymentMethod: 'Cash on delivery',
          },
          updatedAt: now,
        };
        if (customerId) {
          orderPatch.customerId = customerId;
        }
        if (authoritativeTotals) {
          orderPatch.subtotal = authoritativeTotals.subtotal;
          orderPatch.discountAmount = authoritativeTotals.couponDiscount;
          orderPatch.shippingAmount = authoritativeTotals.shippingCost;
          orderPatch.totalAmount = authoritativeTotals.finalTotal;
          finalOrderSnapshot = {
            ...finalOrderSnapshot,
            subtotal: authoritativeTotals.subtotal,
            discountAmount: authoritativeTotals.couponDiscount,
            shippingAmount: authoritativeTotals.shippingCost,
            totalAmount: authoritativeTotals.finalTotal,
            paymentStatus: 'COD',
          };
        }

        await supabaseAdmin
          .from('ecommerce_orders')
          .update(orderPatch)
          .eq('id', orderRow.id);

        if (authoritativeTotals) {
          await supabaseAdmin
            .from('ecommerce_payments')
            .update({ amount: authoritativeTotals.finalTotal, updatedAt: now })
            .eq('orderId', orderRow.id);
        }

        const trackingNum = `CX-EXP-${Math.floor(100000 + Math.random() * 900000)}`;
        const carrier = payload.shippingSpeed === 'exp' ? 'CarXen Express Dedicated Line' : 'CarXen Dedicated Logistics Fleet';

        await supabaseAdmin.from('ecommerce_shipments').insert({
          id: `ship_${crypto.randomUUID().replace(/-/g, '')}`,
          orderId: orderRow.id,
          storeId: orderRow.storeId,
          factoryId: orderRow.factoryId,
          shipmentNumber: `SHP-${placement.order.orderNumber}`,
          status: 'CONFIRMED',
          carrier,
          trackingNumber: trackingNum,
          shippingAddressSnapshot: orderRow.shippingAddressSnapshot || payload.shippingAddress,
          metadata: { estimatedDelivery: payload.shippingSpeed === 'exp' ? 'Within 48 hours' : 'Within 3-4 days' },
          createdAt: now,
          updatedAt: now,
        });

        finalOrderSnapshot = {
          ...finalOrderSnapshot,
          carrier,
          trackingNumber: trackingNum,
          estimatedDelivery: payload.shippingSpeed === 'exp' ? 'Within 48 hours' : 'Within 3-4 days',
        };

        // Auto-persist delivery address ONLY for authenticated customers
        if (customerId) {
          try {
            const shippingSnap = orderRow.shippingAddressSnapshot || payload.shippingAddress;
            await persistShippingAddressToCustomer({
              customerId,
              recipientName: shippingSnap?.name || payload.customer?.name,
              phone: shippingSnap?.phone || payload.customer?.phone,
              addressLine1: shippingSnap?.addressLine1 || '',
              addressLine2: shippingSnap?.addressLine2 || null,
              city: shippingSnap?.city || 'Delhi',
              state: shippingSnap?.state || 'Delhi',
              postalCode: shippingSnap?.postalCode || '',
              country: shippingSnap?.country || 'India',
            });
          } catch (addrErr) {
            console.warn('Failed to auto-persist address after COD order:', addrErr);
          }
        }
      }
    } catch (linkErr) {
      console.warn('Could not link customer/shipment to placed order:', linkErr);
    }

    const response = NextResponse.json(
      { order: finalOrderSnapshot },
      {
        status: 201,
        headers: { 'Cache-Control': 'no-store' },
      },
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

    return response;
  } catch (error) {
    if (error instanceof StorefrontOrderError) {
      if (error.status >= 500) {
        console.error('Storefront order creation failed', error.logCode);
      }
      return errorResponse(error.message, error.status);
    }

    console.error('Storefront order creation failed', 'unexpected_failure');
    return errorResponse('The order service could not save this order right now.', 502);
  }
}
