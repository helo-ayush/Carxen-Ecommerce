import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { cookies } from 'next/headers';
import { getSupabaseAdmin } from '@/lib/server/supabase-admin';
import {
  RAZORPAY_BINDING_COOKIE_NAME,
  computeCartHash,
  computeShippingAddressHash,
  signRazorpayOrderBinding,
  verifyRazorpayOrderBinding,
} from '@/lib/server/razorpay-binding';
import { getAuthenticatedCustomer, resolveStoreMeta } from '@/lib/server/customer';
import { sanitizeOrderFreeText } from '@/lib/server/validation';
import { resolveIdempotentPaymentOrder, rollbackFailedPaidOrder } from '@/lib/server/payment-idempotency';
import { getStorefrontProducts } from '@/lib/storefront/catalog';
import { resolveStorefrontProductById, type Product } from '@/data/products';
import { calculateItemPriceWithOfferLimit } from '@/lib/storefront/wholesale-pricing';
import { aggregateAndValidateCartItems } from '@/lib/storefront/cart-items';
import {
  createRazorpayOrder,
  getRazorpayConfig,
  verifyRazorpaySignature,
  fetchAndVerifyRazorpayPayment,
} from '@/lib/server/razorpay';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const {
      action,
      items,
      businessName,
      tradeName,
      gstin,
      pan,
      representativeName,
      email,
      phone,
      shippingAddress,
      billingAddress,
      poNumber,
      requestedDeliveryDate,
      partialShipmentAllowed,
      factoryNotes,
      couponCode,
      discountAmount,
      saveAddressToAccount,
      warehouseLabel,
      paymentMethod,
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
    } = body || {};

    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json(
        { error: 'Your wholesale order basket is empty. Please add SKUs with valid MOQs.' },
        { status: 400 }
      );
    }

    if (!businessName?.trim()) {
      return NextResponse.json(
        { error: 'Legal Business Name is required for wholesale orders.' },
        { status: 400 }
      );
    }

    let authUser: any = null;
    let customer: any = null;
    try {
      const auth = await getAuthenticatedCustomer(request);
      authUser = auth.user;
      customer = auth.customer;
    } catch {
      // Handled below by strict auth check
    }

    if (!authUser || !customer) {
      return NextResponse.json(
        { error: 'Authentication required. Please sign in with an approved wholesale account.' },
        { status: 401 }
      );
    }

    if (customer.b2bStatus !== 'APPROVED') {
      return NextResponse.json(
        { error: 'Wholesale portal access requires an approved B2B dealer account.' },
        { status: 403 }
      );
    }

    // Resolve store & factory context early so we can validate custom stock and attach DB productIds
    const { storeId, factoryId } = await resolveStoreMeta();
    const supabaseAdmin = getSupabaseAdmin();

    // Load catalog to get authoritative wholesale pricing & verify MOQs
    let catalog: Product[] = [];
    try {
      const catalogRes = await getStorefrontProducts({ isWholesale: true });
      catalog = catalogRes.products || [];
    } catch {}

    const { data: dbProductRows } = await supabaseAdmin
      .from('ecommerce_products')
      .select('id, publicId, slug')
      .eq('storeId', storeId);
    const dbProductByPublicId = new Map<number, { id: string; slug: string }>();
    for (const row of dbProductRows || []) {
      const pubId = Number(row.publicId);
      if (Number.isFinite(pubId)) {
        dbProductByPublicId.set(pubId, { id: String(row.id), slug: String(row.slug || '') });
      }
    }

    let subtotal = 0;
    const validatedItems: {
      productId: number;
      dbProductId: string | null;
      productName: string;
      sku: string;
      productSlug: string | null;
      quantity: number;
      unitPrice: number;
      totalPrice: number;
      taxRate: number;
    }[] = [];

    let aggregatedItems;
    try {
      aggregatedItems = aggregateAndValidateCartItems(items);
    } catch (aggErr: any) {
      return NextResponse.json(
        { error: aggErr?.message || 'Invalid wholesale basket items.' },
        { status: 400 }
      );
    }

    for (const item of aggregatedItems) {
      const pid = item.productId;
      const qty = item.quantity;

      const p = resolveStorefrontProductById(catalog, pid);
      if (!p) {
        return NextResponse.json(
          { error: `Product #${pid} was not found in the wholesale catalog.` },
          { status: 400 }
        );
      }

      const moq = Math.max(1, p.b2bMoq || 5);
      if (qty < moq) {
        return NextResponse.json(
          { error: `Item "${p.n}" requires a minimum wholesale order quantity (MOQ) of ${moq} units (entered: ${qty}).` },
          { status: 400 }
        );
      }

      if (p.inStock === false) {
        return NextResponse.json(
          { error: `Item "${p.n}" is currently out of stock.` },
          { status: 409 }
        );
      }

      if (p.isCustomProduct && typeof p.stockCount === 'number') {
        if (p.stockCount <= 0) {
          return NextResponse.json(
            { error: `Item "${p.n}" is currently out of stock.` },
            { status: 409 }
          );
        }
        if (qty > p.stockCount) {
          return NextResponse.json(
            { error: `Only ${p.stockCount} unit(s) of "${p.n}" are currently available.` },
            { status: 409 }
          );
        }
      }

      const dbProd = dbProductByPublicId.get(p.id);
      const priceResult = calculateItemPriceWithOfferLimit(p, qty, true);
      const lineSubtotal = priceResult.totalPrice;
      const unitWholesalePrice = Math.round(lineSubtotal / qty);

      const itemTaxRate =
        typeof p.wholesaleTaxRate === 'number' && p.wholesaleTaxRate >= 0
          ? p.wholesaleTaxRate
          : typeof p.taxRate === 'number' && p.taxRate >= 0
            ? p.taxRate
            : 18;

      subtotal += lineSubtotal;
      validatedItems.push({
        productId: p.id,
        dbProductId: dbProd?.id || null,
        productName: p.n,
        sku: p.slug || `CX-SKU-${p.id}`,
        productSlug: dbProd?.slug || p.slug || null,
        quantity: qty,
        unitPrice: unitWholesalePrice,
        totalPrice: lineSubtotal,
        taxRate: itemTaxRate,
      });
    }

    if (validatedItems.length === 0) {
      return NextResponse.json(
        { error: 'No valid wholesale products found in the submitted basket.' },
        { status: 400 }
      );
    }

    // Validate coupon and apply authoritative discounts (reject client-supplied discountAmount)
    let couponDiscount = 0;
    let campaignId: string | null = null;
    let validCouponCode: string | null = null;

    if (couponCode && typeof couponCode === 'string' && couponCode.trim()) {
      const codeUpper = couponCode.trim().toUpperCase();
      const supabaseAdmin = getSupabaseAdmin();
      const { data: campaign } = await supabaseAdmin
        .from('ecommerce_campaigns')
        .select('*')
        .eq('storeId', storeId)
        .eq('code', codeUpper)
        .eq('status', 'ACTIVE')
        .maybeSingle();

      if (!campaign) {
        return NextResponse.json(
          { error: `Coupon "${codeUpper}" is invalid or expired.` },
          { status: 400 }
        );
      }

      const now = new Date();
      if (campaign.startsAt && new Date(campaign.startsAt) > now) {
        return NextResponse.json(
          { error: `Coupon "${campaign.code}" is not active yet.` },
          { status: 400 }
        );
      }
      if (campaign.endsAt && new Date(campaign.endsAt) < now) {
        return NextResponse.json(
          { error: `Coupon "${campaign.code}" has expired.` },
          { status: 400 }
        );
      }
      if (campaign.usageLimit && campaign.usageCount && Number(campaign.usageCount) >= Number(campaign.usageLimit)) {
        return NextResponse.json(
          { error: `Coupon "${campaign.code}" has reached its maximum usage limit.` },
          { status: 400 }
        );
      }
      if (campaign.minimumOrderAmount && subtotal < Number(campaign.minimumOrderAmount)) {
        return NextResponse.json(
          {
            error: `Minimum order of ₹${Number(campaign.minimumOrderAmount).toLocaleString('en-IN')} required to use coupon "${campaign.code}". Current subtotal is ₹${subtotal.toLocaleString('en-IN')}.`,
          },
          { status: 400 }
        );
      }

      // Check audience eligibility and targeted B2B buyer rules strictly against authenticated dealer record
      const rules = campaign.audienceRules && typeof campaign.audienceRules === 'object' ? campaign.audienceRules : {};
      const targetEmail = rules.targetWholesaleBuyerEmail ? String(rules.targetWholesaleBuyerEmail).toLowerCase().trim() : null;
      const targetName = rules.targetWholesaleBuyerName ? String(rules.targetWholesaleBuyerName).toLowerCase().trim() : null;
      const targetBuyerId = rules.targetWholesaleBuyerId ? String(rules.targetWholesaleBuyerId).trim() : null;

      const buyerEmail = (customer.email || authUser?.email || '').toLowerCase().trim();
      const buyerBiz = (customer.businessName || '').toLowerCase().trim();
      const buyerTrade = (customer.tradeName || '').toLowerCase().trim();
      const buyerName = (customer.name || '').toLowerCase().trim();
      const buyerId = customer.id || authUser?.id || '';

      const isTargeted = Boolean(targetEmail || targetName || targetBuyerId);

      if (isTargeted) {
        let matches = false;
        if (targetBuyerId && buyerId && targetBuyerId === buyerId) {
          matches = true;
        }
        if (!matches && targetEmail && buyerEmail && targetEmail === buyerEmail) {
          matches = true;
        }
        if (!matches && !targetBuyerId && !targetEmail && targetName) {
          if ((buyerBiz && buyerBiz === targetName) || (buyerTrade && buyerTrade === targetName)) {
            matches = true;
          }
        }

        if (!matches) {
          const targetLabel = rules.targetWholesaleBuyerName || rules.targetWholesaleBuyerEmail || 'an assigned business partner';
          return NextResponse.json(
            { error: `Coupon "${campaign.code}" is exclusive to ${targetLabel}.` },
            { status: 400 }
          );
        }
      }

      // Authoritative discount calculation strictly from DB campaign settings
      validCouponCode = campaign.code;
      campaignId = campaign.id;
      const rawVal = Number(campaign.discountValue) || 0;
      if (campaign.discountType === 'PERCENTAGE' || campaign.discountType === 'Percentage') {
        const pct = Math.min(100, Math.max(0, rawVal));
        couponDiscount = Math.round((subtotal * pct) / 100);
        if (campaign.maxDiscountAmount && couponDiscount > Number(campaign.maxDiscountAmount)) {
          couponDiscount = Math.round(Number(campaign.maxDiscountAmount));
        }
      } else {
        couponDiscount = Math.max(0, Math.round(rawVal));
      }
      couponDiscount = Math.min(subtotal, Math.max(0, couponDiscount));
    }

    const discountedSubtotal = Math.max(0, subtotal - couponDiscount);
    const isRazorpay = paymentMethod === 'Razorpay' || paymentMethod === 'razorpay';
    const isCod = !isRazorpay && action !== 'create-razorpay-order';

    // When wholesale buyer selects COD, do not add GST; when Razorpay/Online, compute per-product GST rate proportionally after coupon discount
    const discountRatio = subtotal > 0 ? discountedSubtotal / subtotal : 0;
    const gstAmount = isCod
      ? 0
      : Math.round(
          validatedItems.reduce((sum, it) => {
            const rate = typeof it.taxRate === 'number' && it.taxRate >= 0 ? it.taxRate : 18;
            return sum + it.totalPrice * discountRatio * (rate / 100);
          }, 0)
        );

    // Calculate authoritative B2B Logistics & Commercial Freight from DB Store settings
    let shippingAmount = 0;
    try {
      const { data: storeRow } = await supabaseAdmin
        .from('ecommerce_stores')
        .select('settings')
        .eq('id', storeId)
        .maybeSingle();

      const storeShipping = (storeRow?.settings as any)?.storefront?.shipping;
      const b2b = storeShipping?.b2b;
      const b2bMode = b2b?.mode || 'free_factory';
      const flatFreightFee = typeof b2b?.flatFreightFee === 'number' ? b2b.flatFreightFee : 499;
      const freeFreightThreshold = typeof b2b?.freeFreightThreshold === 'number' ? b2b.freeFreightThreshold : 15000;

      const bulky = storeShipping?.bulky;
      const bulkyEnabled = bulky?.enabled !== false;
      const bulkyFee = typeof bulky?.fee === 'number' ? bulky.fee : 250;
      const bulkyCategories: string[] = Array.isArray(bulky?.categories)
        ? bulky.categories
        : ['Seat Covers', '7D & All-Weather Floor Mats', 'Boot & Trunk Liners'];

      const hasBulkyItems = bulkyEnabled && validatedItems.some((it) => {
        const prod = resolveStorefrontProductById(catalog, it.productId);
        const cat = (prod?.c || '').trim().toLowerCase();
        const name = (it.productName || '').trim().toLowerCase();
        return bulkyCategories.some((bc) => {
          const bcl = bc.trim().toLowerCase();
          return Boolean(bcl && ((cat && (cat.includes(bcl) || bcl.includes(cat))) || name.includes(bcl)));
        });
      });
      const bulkySurcharge = hasBulkyItems ? bulkyFee : 0;

      let freight = 0;
      if (b2bMode === 'flat_freight') {
        if (freeFreightThreshold > 0 && discountedSubtotal >= freeFreightThreshold) {
          freight = 0;
        } else {
          freight = flatFreightFee;
        }
      } else if (b2bMode === 'to_pay_delivery') {
        freight = 0;
      } else {
        freight = 0;
      }

      shippingAmount = freight + bulkySurcharge;
    } catch (e) {
      console.warn('Could not authoritatively calculate B2B freight:', e);
      shippingAmount = Number(body?.shippingAmount) || 0;
    }

    const totalOrderValue = discountedSubtotal + gstAmount + shippingAmount;

    // ACTION: Create Razorpay Order for B2B Checkout
    if (action === 'create-razorpay-order') {
      const amountInPaise = Math.round(totalOrderValue * 100);
      const receipt = `cx_ws_${Date.now()}_${Math.floor(Math.random() * 1000)}`;

      const rzpOrder = await createRazorpayOrder({
        amountInPaise,
        currency: 'INR',
        receipt,
        notes: {
          storeSlug: 'carxen',
          channel: 'WHOLESALE_PORTAL',
          businessName: businessName?.trim() || '',
          customerName: representativeName?.trim() || businessName?.trim() || 'Wholesale Buyer',
          customerEmail: email?.trim() || '',
          customerPhone: phone?.trim() || '',
          gstin: gstin?.trim().toUpperCase() || '',
          couponCode: validCouponCode || '',
          discountAmount: String(couponDiscount),
        },
      });

      const { keyId } = getRazorpayConfig();

      const bindingToken = signRazorpayOrderBinding({
        razorpayOrderId: rzpOrder.id,
        cartHash: computeCartHash({
          items: validatedItems.map((it) => ({
            productId: it.productId,
            quantity: it.quantity,
            unitPrice: it.unitPrice,
          })),
          shippingSpeed: 'wholesale',
          couponCode: validCouponCode,
        }),
        amountInPaise,
        currency: 'INR',
        customerId: customer?.id || null,
        shippingAddressHash: computeShippingAddressHash(shippingAddress),
        couponCode: validCouponCode,
      });

      const response = NextResponse.json({
        success: true,
        razorpayOrderId: rzpOrder.id,
        amount: amountInPaise,
        currency: 'INR',
        keyId,
        subtotal,
        discountAmount: couponDiscount,
        couponCode: validCouponCode,
        gstAmount,
        totalAmount: totalOrderValue,
      });

      response.cookies.set(RAZORPAY_BINDING_COOKIE_NAME, bindingToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        path: '/',
        maxAge: 30 * 60,
      });

      return response;
    }

    // ORDER PLACEMENT FLOW
    if (!shippingAddress?.line1 || !shippingAddress?.city || !shippingAddress?.postalCode) {
      return NextResponse.json(
        { error: 'Complete delivery address (line 1, city, and 6-digit PIN) is required.' },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();

    const paymentStatus: 'PAID' | 'PENDING' = isRazorpay ? 'PAID' : 'PENDING';
    const resolvedPaymentMethod = isRazorpay ? 'Razorpay Secure (UPI / Cards / NetBanking)' : 'Cash on delivery';

    // Step 1: Verification if payment is via Razorpay
    let verifiedPayment: any = null;
    if (isRazorpay) {
      if (!razorpayOrderId || !razorpayPaymentId) {
        return NextResponse.json(
          { error: 'Missing Razorpay order ID or payment ID for online payment.' },
          { status: 400 }
        );
      }

      // Verify signed checkout binding for wholesale Razorpay order
      const cookieStore = await cookies();
      const bindingCookie = cookieStore.get(RAZORPAY_BINDING_COOKIE_NAME)?.value;
      const bindingCheck = verifyRazorpayOrderBinding(bindingCookie, {
        razorpayOrderId,
        cartHash: computeCartHash({
          items: validatedItems.map((it) => ({
            productId: it.productId,
            quantity: it.quantity,
            unitPrice: it.unitPrice,
          })),
          shippingSpeed: 'wholesale',
          couponCode: validCouponCode,
        }),
        amountInPaise: Math.round(totalOrderValue * 100),
        currency: 'INR',
        customerId: customer?.id || null,
        shippingAddressHash: computeShippingAddressHash(shippingAddress),
        couponCode: validCouponCode,
      });
      if (!bindingCheck.ok) {
        return NextResponse.json(
          { error: bindingCheck.reason },
          { status: 400 }
        );
      }

      // Verify HMAC-SHA256 signature
      const isValid = verifyRazorpaySignature({
        razorpay_order_id: razorpayOrderId,
        razorpay_payment_id: razorpayPaymentId,
        razorpay_signature: razorpaySignature || '',
      });
      if (!isValid) {
        return NextResponse.json(
          { error: 'Payment signature verification failed. Please try again.' },
          { status: 400 }
        );
      }

      // Direct Razorpay API verification (checks status, order_id, and amount)
      const amountInPaise = Math.round(totalOrderValue * 100);
      try {
        verifiedPayment = await fetchAndVerifyRazorpayPayment({
          razorpay_payment_id: razorpayPaymentId,
          expected_order_id: razorpayOrderId,
          expected_amount_in_paise: amountInPaise,
        });
      } catch (paymentErr: any) {
        console.error('Razorpay B2B payment verification failed:', paymentErr);
        return NextResponse.json(
          { error: paymentErr?.message || 'Payment could not be verified with Razorpay.' },
          { status: 400 }
        );
      }

      // Anti-replay & idempotent retry check
      const supabaseAdmin = getSupabaseAdmin();
      const idempotency = await resolveIdempotentPaymentOrder(
        supabaseAdmin,
        razorpayPaymentId,
        customer?.id || null,
        razorpayOrderId
      );

      if (idempotency.kind === 'idempotent') {
        return NextResponse.json({
          success: true,
          idempotent: true,
          order: idempotency.order,
          message: 'Wholesale order already recorded for this payment.',
        });
      }
      if (idempotency.kind === 'conflict') {
        console.error('Duplicate B2B payment reuse attempt:', razorpayPaymentId);
        return NextResponse.json(
          { error: 'This payment transaction has already been recorded for an existing order.' },
          { status: 409 }
        );
      }
    }

    const now = new Date().toISOString();

    const orderMetadata = isRazorpay
      ? {
          razorpay_order_id: razorpayOrderId,
          razorpay_payment_id: razorpayPaymentId,
          razorpay_signature: razorpaySignature || null,
          paid_amount_in_paise: Math.round(totalOrderValue * 100),
          paid_at: now,
          payment_method: verifiedPayment?.method || 'razorpay',
        }
      : null;

    const customerSnapshot = {
      businessName: sanitizeOrderFreeText(businessName, 160),
      tradeName: sanitizeOrderFreeText(tradeName, 160) || null,
      gstin: gstin?.trim().toUpperCase() || null,
      pan: pan?.trim().toUpperCase() || null,
      representativeName: sanitizeOrderFreeText(representativeName || customer?.name || authUser?.user_metadata?.full_name || 'Authorized Buyer', 120),
      email: (customer?.email || authUser?.email || '').trim().toLowerCase(),
      phone: sanitizeOrderFreeText(phone || customer?.phone || '', 32),
      wholesaleTier: customer?.wholesaleTier || 'tier1',
      b2bStatus: customer?.b2bStatus || 'APPROVED',
      isB2BWholesale: true,
      paymentMethod: resolvedPaymentMethod,
      orderMetadata: orderMetadata || null,
      poNumber: sanitizeOrderFreeText(poNumber, 64) || null,
      requestedDeliveryDate: sanitizeOrderFreeText(requestedDeliveryDate, 64) || null,
      partialShipmentAllowed: Boolean(partialShipmentAllowed),
      consignmentNotes: sanitizeOrderFreeText(factoryNotes, 500) || null,
      couponCode: validCouponCode || null,
      couponDiscount,
    };

    const shippingSnapshot = {
      recipientName: sanitizeOrderFreeText(shippingAddress.recipientName || representativeName || businessName, 120),
      companyName: sanitizeOrderFreeText(businessName, 160),
      phone: sanitizeOrderFreeText(shippingAddress.phone || phone || '', 32),
      line1: sanitizeOrderFreeText(shippingAddress.line1, 200),
      line2: sanitizeOrderFreeText(shippingAddress.line2, 200),
      city: sanitizeOrderFreeText(shippingAddress.city, 80),
      state: sanitizeOrderFreeText(shippingAddress.state || 'Maharashtra', 80),
      postalCode: sanitizeOrderFreeText(shippingAddress.postalCode, 16),
      country: 'IN',
      dispatchPreference: partialShipmentAllowed ? 'Partial Dispatch Allowed' : 'Complete Dispatch Only',
      poNumber: sanitizeOrderFreeText(poNumber, 64) || null,
      requestedDeliveryDate: sanitizeOrderFreeText(requestedDeliveryDate, 64) || null,
      consignmentNotes: sanitizeOrderFreeText(factoryNotes, 500) || null,
    };

    const billingSnapshot = billingAddress?.line1
      ? {
          recipientName: sanitizeOrderFreeText(billingAddress.recipientName || businessName, 120),
          companyName: sanitizeOrderFreeText(businessName, 160),
          phone: sanitizeOrderFreeText(billingAddress.phone || phone || '', 32),
          line1: sanitizeOrderFreeText(billingAddress.line1, 200),
          line2: sanitizeOrderFreeText(billingAddress.line2, 200),
          city: sanitizeOrderFreeText(billingAddress.city, 80),
          state: sanitizeOrderFreeText(billingAddress.state || 'Maharashtra', 80),
          postalCode: sanitizeOrderFreeText(billingAddress.postalCode, 16),
          country: 'IN',
          gstin: gstin?.trim().toUpperCase() || null,
        }
      : shippingSnapshot;

    const formattedNotes = [
      customerSnapshot.poNumber ? `PO Reference: ${customerSnapshot.poNumber}` : null,
      customerSnapshot.requestedDeliveryDate ? `Target Delivery Date: ${customerSnapshot.requestedDeliveryDate}` : null,
      partialShipmentAllowed ? 'Partial batch consignment dispatch allowed' : 'Ship complete consignment only',
      customerSnapshot.consignmentNotes ? `Consignment Notes: ${customerSnapshot.consignmentNotes}` : null,
      validCouponCode ? `Coupon Applied: ${validCouponCode} (-₹${couponDiscount})` : null,
    ].filter(Boolean).join(' | ');

    // Insert authoritative wholesale order in ecommerce_orders with collision retry
    const MAX_ORDER_INSERT_RETRIES = 5;
    let orderInserted = false;
    let orderNumber = '';
    let orderId = '';
    let lastInsertError: any = null;

    for (let attempt = 1; attempt <= MAX_ORDER_INSERT_RETRIES; attempt++) {
      orderId = `ord_${crypto.randomUUID().replace(/-/g, '')}`;
      // High-entropy 6-digit random identifier (100000 to 999999 -> 900,000 combinations)
      const randDigits = Math.floor(100000 + Math.random() * 900000);
      orderNumber = `CX-B2B-${randDigits}`;

      const { error: insertErr } = await supabase
        .from('ecommerce_orders')
        .insert({
          id: orderId,
          storeId,
          factoryId,
          orderNumber,
          customerId: customer?.id || null,
          campaignId: campaignId || null,
          couponCode: validCouponCode || null,
          channel: 'WHOLESALE_PORTAL',
          status: 'CONFIRMED',
          paymentStatus,
          fulfillmentStatus: 'PENDING',
          currency: 'INR',
          subtotal,
          discountAmount: couponDiscount,
          taxAmount: gstAmount,
          shippingAmount,
          totalAmount: totalOrderValue,
          customerSnapshot,
          shippingAddressSnapshot: shippingSnapshot,
          billingAddressSnapshot: billingSnapshot,
          notes: formattedNotes || 'Wholesale Order placed via /wholesale portal.',
          placedAt: now,
          createdAt: now,
          updatedAt: now,
        });

      if (!insertErr) {
        orderInserted = true;
        break;
      }

      lastInsertError = insertErr;
      const isDuplicateKey =
        insertErr.code === '23505' ||
        insertErr.message?.toLowerCase().includes('duplicate') ||
        insertErr.message?.toLowerCase().includes('unique');

      if (isDuplicateKey && attempt < MAX_ORDER_INSERT_RETRIES) {
        console.warn(`[Wholesale Order] Order number collision on ${orderNumber}. Retrying attempt ${attempt + 1}/${MAX_ORDER_INSERT_RETRIES}...`);
        continue;
      } else {
        console.error('[Wholesale Order] Database insertion error:', insertErr);
        break;
      }
    }

    if (!orderInserted) {
      console.error('Failed to create wholesale order in database after retries:', lastInsertError);
      return NextResponse.json(
        { error: 'Could not record wholesale order. Please review your details and try again.' },
        { status: 500 }
      );
    }

    // Insert order line items
    const orderItemsRows = validatedItems.map((it) => ({
      id: `item_${crypto.randomUUID().replace(/-/g, '')}`,
      orderId,
      storeId,
      factoryId,
      ...(it.dbProductId ? { productId: it.dbProductId } : {}),
      productPublicId: it.productId,
      ...(it.productSlug ? { productSlug: it.productSlug } : {}),
      nameSnapshot: it.productName,
      skuSnapshot: it.sku,
      quantity: it.quantity,
      unitPriceSnapshot: it.unitPrice,
      lineSubtotal: it.totalPrice,
      metadata: { isWholesale: true },
      createdAt: now,
      updatedAt: now,
    }));

    const { error: itemsInsertErr } = await supabase
      .from('ecommerce_order_items')
      .insert(orderItemsRows);

    if (itemsInsertErr) {
      console.error('Failed to insert wholesale order line items:', itemsInsertErr);
      await rollbackFailedPaidOrder(supabase, { orderId, storeId });
      return NextResponse.json(
        { error: 'Could not record wholesale order line items. Please try again.' },
        { status: 500 }
      );
    }

    // If paid via Razorpay, insert payment record BEFORE campaign increment/shipment; rollback on replay conflict
    if (isRazorpay && razorpayPaymentId) {
      const { error: payErr } = await supabase.from('ecommerce_payments').insert({
        id: `pay_${crypto.randomUUID().replace(/-/g, '')}`,
        orderId,
        storeId,
        factoryId,
        provider: 'razorpay',
        providerPaymentId: razorpayPaymentId,
        method: verifiedPayment?.method || 'ONLINE',
        status: 'CAPTURED',
        amount: totalOrderValue,
        currency: 'INR',
        metadata: {
          razorpay_order_id: razorpayOrderId,
          razorpay_payment_id: razorpayPaymentId,
          razorpay_signature: razorpaySignature || null,
          paid_amount_in_paise: Math.round(totalOrderValue * 100),
          paid_at: now,
        },
        paidAt: now,
        createdAt: now,
        updatedAt: now,
      });

      if (payErr) {
        console.error('Wholesale payment record insert failed (possible replay race):', payErr);
        await rollbackFailedPaidOrder(supabase, { orderId, storeId });
        const retry = await resolveIdempotentPaymentOrder(
          supabase,
          razorpayPaymentId,
          customer?.id || null,
          razorpayOrderId
        );
        if (retry.kind === 'idempotent') {
          return NextResponse.json({
            success: true,
            idempotent: true,
            order: retry.order,
            message: 'Wholesale order already recorded for this payment.',
          });
        }
        return NextResponse.json(
          { error: 'This payment transaction has already been recorded for an existing order.' },
          { status: 409 }
        );
      }
    }

    // Atomically increment coupon campaign usage if applicable
    if (campaignId) {
      if (process.env.DATABASE_URL || process.env.DIRECT_URL) {
        const { getPostgresPool } = await import('@/lib/server/pg-supabase-adapter');
        const pool = getPostgresPool();
        const incRes = await pool.query(
          `UPDATE ecommerce_campaigns
           SET "usageCount" = COALESCE("usageCount", 0) + 1, "updatedAt" = $2
           WHERE id = $1 AND ("usageLimit" IS NULL OR COALESCE("usageCount", 0) < "usageLimit")
           RETURNING "usageCount"`,
          [campaignId, now]
        );
        if (incRes.rows.length === 0) {
          await rollbackFailedPaidOrder(supabase, { orderId, storeId });
          return NextResponse.json(
            { error: `Coupon "${validCouponCode}" has reached its maximum usage limit.` },
            { status: 409 }
          );
        }
      } else {
        const { data: currentCamp } = await supabase
          .from('ecommerce_campaigns')
          .select('usageCount, usageLimit')
          .eq('id', campaignId)
          .maybeSingle();
        const curCount = Number(currentCamp?.usageCount) || 0;
        if (currentCamp?.usageLimit && curCount >= Number(currentCamp.usageLimit)) {
          await rollbackFailedPaidOrder(supabase, { orderId, storeId });
          return NextResponse.json(
            { error: `Coupon "${validCouponCode}" has reached its maximum usage limit.` },
            { status: 409 }
          );
        }
        await supabase
          .from('ecommerce_campaigns')
          .update({ usageCount: curCount + 1, updatedAt: now })
          .eq('id', campaignId);
      }
    }

    // Insert initial factory shipment tracking stub
    try {
      await supabase.from('ecommerce_shipments').insert({
        id: `ship_${crypto.randomUUID().replace(/-/g, '')}`,
        orderId,
        storeId,
        factoryId,
        shipmentNumber: `SHP-${orderNumber}`,
        status: 'CONFIRMED',
        carrier: 'CarXen Dedicated Logistics Fleet',
        trackingNumber: `CX-B2B-EXP-${Math.floor(100000 + Math.random() * 900000)}`,
        shippingAddressSnapshot: shippingSnapshot,
        metadata: {
          orderType: 'Wholesale B2B Batch Consignment',
          paymentMethod: resolvedPaymentMethod,
          paymentStatus,
          requestedDeliveryDate: requestedDeliveryDate || 'Standard Factory Lead Time (3–5 Days)',
        },
        createdAt: now,
        updatedAt: now,
      });
    } catch {}

    // Auto-persist warehouse address to account if customer has no saved addresses or saveAddressToAccount is requested
    const targetCustId = customer?.id || authUser?.id;
    if (targetCustId && shippingAddress?.line1 && shippingAddress?.postalCode) {
      try {
        const { data: existingAddresses } = await supabase
          .from('ecommerce_addresses')
          .select('id, line1, postalCode')
          .eq('customerId', targetCustId);

        const shouldSave =
          saveAddressToAccount !== false &&
          (Boolean(saveAddressToAccount) || !existingAddresses || existingAddresses.length === 0);

        if (shouldSave) {
          const alreadyExists = existingAddresses?.some(
            (a: any) =>
              a.line1?.toLowerCase().trim() === shippingAddress.line1.toLowerCase().trim() &&
              a.postalCode?.trim() === shippingAddress.postalCode.trim()
          );

          if (!alreadyExists) {
            const newAddrId = `addr_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
            const isFirst = !existingAddresses || existingAddresses.length === 0;
            await supabase.from('ecommerce_addresses').insert({
              id: newAddrId,
              storeId,
              factoryId,
              customerId: targetCustId,
              label: (warehouseLabel || (isFirst ? 'Central Workshop & Warehouse' : 'Regional Warehouse')).trim(),
              addressType: 'SHIPPING',
              recipientName: (shippingAddress.recipientName || representativeName || businessName || 'Warehouse Manager').trim(),
              phone: (shippingAddress.phone || phone || '').trim(),
              line1: shippingAddress.line1.trim(),
              line2: shippingAddress.line2?.trim() || null,
              city: (shippingAddress.city || 'Delhi').trim(),
              state: (shippingAddress.state || 'Delhi').trim(),
              postalCode: shippingAddress.postalCode.trim(),
              country: (shippingAddress.country || 'India').trim(),
              isDefault: isFirst,
              createdAt: now,
              updatedAt: now,
            });
          }
        }
      } catch (addrErr) {
        console.warn('Could not auto-persist warehouse address to account in order route:', addrErr);
      }
    }

    return NextResponse.json({
      success: true,
      order: {
        id: orderId,
        orderNumber,
        status: 'CONFIRMED',
        paymentStatus,
        paymentMethod: resolvedPaymentMethod,
        subtotal,
        taxAmount: gstAmount,
        totalAmount: totalOrderValue,
        itemsCount: validatedItems.length,
        totalUnits: validatedItems.reduce((sum, it) => sum + it.quantity, 0),
        poNumber: poNumber || null,
        placedAt: now,
      },
      message: 'Wholesale order placed successfully.',
    });
  } catch (err) {
    console.error('Unexpected error in wholesale order placement:', err);
    return NextResponse.json(
      { error: 'An unexpected issue occurred while submitting your order. Please try again.' },
      { status: 500 }
    );
  }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const orderNumber = searchParams.get('orderNumber') || searchParams.get('id');

    if (!orderNumber || !orderNumber.trim()) {
      return NextResponse.json({ error: 'Order reference is required.' }, { status: 400 });
    }

    const { user, customer } = await getAuthenticatedCustomer(request);
    if (!user && !customer) {
      return NextResponse.json({ error: 'Authentication required to view wholesale order details.' }, { status: 401 });
    }

    const supabase = getSupabaseAdmin();
    const cleanNum = orderNumber.trim();

    const { data: order, error: orderErr } = await supabase
      .from('ecommerce_orders')
      .select('*')
      .or(`orderNumber.eq.${cleanNum},id.eq.${cleanNum}`)
      .maybeSingle();

    if (orderErr || !order) {
      return NextResponse.json({ error: 'Order not found.' }, { status: 404 });
    }

    // Authorization verification
    const authEmail = (user?.email || customer?.email || '').toLowerCase().trim();
    const custId = customer?.id || user?.id || '';
    const snapEmail = ((order.customerSnapshot as any)?.email || '').toLowerCase().trim();
    const orderCustId = order.customerId || '';

    const isAuthorized =
      (custId && orderCustId && custId === orderCustId) ||
      (authEmail && snapEmail && authEmail === snapEmail) ||
      user?.role === 'admin';

    if (!isAuthorized) {
      return NextResponse.json({ error: 'You are not authorized to view this consignment.' }, { status: 403 });
    }

    // Fetch line items
    const { data: items } = await supabase
      .from('ecommerce_order_items')
      .select('*')
      .eq('orderId', order.id);

    // Fetch shipment tracking stub
    const { data: shipment } = await supabase
      .from('ecommerce_shipments')
      .select('*')
      .eq('orderId', order.id)
      .maybeSingle();

    // Fetch order history milestones / events
    const { data: events } = await supabase
      .from('ecommerce_order_events')
      .select('*')
      .eq('orderId', order.id)
      .order('createdAt', { ascending: false });

    return NextResponse.json({
      success: true,
      order: {
        ...order,
        items: items || [],
        shipment: shipment || null,
        events: events || [],
      },
    });
  } catch (err: any) {
    console.error('Error fetching wholesale order details:', err);
    return NextResponse.json({ error: 'Failed to retrieve order details.' }, { status: 500 });
  }
}
