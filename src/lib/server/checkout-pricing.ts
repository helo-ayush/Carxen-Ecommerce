import { getStorefrontProducts } from '@/lib/storefront/catalog';
import { resolveStorefrontProductById } from '@/data/products';
import { calculateItemPriceWithOfferLimit } from '@/lib/storefront/wholesale-pricing';
import { validateCoupon, type WholesaleBuyerContext, type StorefrontCoupon } from '@/lib/storefront/coupons';
import { aggregateAndValidateCartItems, RETAIL_MAX_QTY_PER_LINE } from '@/lib/storefront/cart-items';
import { getSupabaseAdmin } from '@/lib/server/supabase-admin';

export interface CartItemInput {
  productId: number;
  quantity: number;
}

export interface AuthoritativeTotalsParams {
  items: CartItemInput[];
  shippingSpeed: 'std' | 'exp';
  paymentMethod?: 'cod' | 'razorpay';
  couponCode?: string | null;
  buyerContext?: WholesaleBuyerContext;
}

export interface AuthoritativeTotalsResult {
  subtotal: number;
  couponDiscount: number;
  shippingCost: number;
  baseShippingCost?: number;
  bulkySurcharge?: number;
  codFee?: number;
  finalTotal: number;
  amountInPaise: number;
  appliedCoupon: string | null;
  couponName: string | null;
  lineItems: Array<{
    productId: number;
    name: string;
    quantity: number;
    unitPrice: number;
    lineSubtotal: number;
    category?: string;
    image?: string;
    chargeableWeightKg?: number;
  }>;
}

/**
 * Calculates authoritative order totals on the server.
 * Guarantees that neither prices, coupon discounts, nor delivery fees
 * can be tampered with by client-side modifications.
 */
export async function calculateAuthoritativeCartTotals(
  params: AuthoritativeTotalsParams
): Promise<AuthoritativeTotalsResult> {
  const maxQty = params.buyerContext?.isWholesaleApproved ? 10_000 : RETAIL_MAX_QTY_PER_LINE;
  const aggregatedItems = aggregateAndValidateCartItems(params.items, { maxQtyPerLine: maxQty });

  // Fetch verified product catalog (include wholesale pricing tiers when buyer is B2B approved)
  const isWholesaleBuyer = Boolean(params.buyerContext?.isWholesaleApproved);
  const catalog = await getStorefrontProducts({ isWholesale: isWholesaleBuyer });
  const products = catalog.products;

  let subtotal = 0;
  const lineItems: AuthoritativeTotalsResult['lineItems'] = [];

  for (const item of aggregatedItems) {
    const qty = item.quantity;
    const product = resolveStorefrontProductById(products, item.productId);

    if (!product) {
      throw new Error(`Product #${item.productId} was not found in the verified catalog.`);
    }

    if (product.inStock === false) {
      throw new Error(`"${product.n}" is currently out of stock.`);
    }
    if (product.isCustomProduct && typeof product.stockCount === 'number') {
      if (product.stockCount <= 0) {
        throw new Error(`"${product.n}" is currently out of stock.`);
      }
      if (qty > product.stockCount) {
        throw new Error(`Only ${product.stockCount} unit(s) of "${product.n}" are currently available.`);
      }
    }

    const priceCalc = calculateItemPriceWithOfferLimit(
      product,
      qty,
      Boolean(params.buyerContext?.isWholesaleApproved)
    );

    subtotal += priceCalc.totalPrice;

    const unitWt =
      typeof product.innerBoxWeight === 'number' && product.innerBoxWeight > 0
        ? product.innerBoxWeightUom === 'g'
          ? product.innerBoxWeight / 1000
          : product.innerBoxWeight
        : 0.5;
    const dimMatches = (product.innerBoxDimensions || product.packageDimensions || '').match(/[\d.]+/g);
    let volWt = 0;
    if (dimMatches && dimMatches.length >= 3) {
      const l = parseFloat(dimMatches[0]);
      const w = parseFloat(dimMatches[1]);
      const h = parseFloat(dimMatches[2]);
      if (Number.isFinite(l) && Number.isFinite(w) && Number.isFinite(h)) {
        volWt = (l * w * h) / 5000;
      }
    }
    const chargeableWeightKg = Math.max(unitWt, volWt) * Math.max(1, qty);

    lineItems.push({
      productId: product.id,
      name: product.n,
      quantity: qty,
      unitPrice: priceCalc.discountedUnitPrice,
      lineSubtotal: priceCalc.totalPrice,
      category: product.c,
      image: product.image || (product.images && product.images[0]),
      chargeableWeightKg,
    });
  }

  // Fetch active store campaigns and live shipping config from DB if any
  let dynamicCoupons: StorefrontCoupon[] = [];
  let storeShippingConfig: any = null;
  try {
    const supabase = getSupabaseAdmin();
    const storeSlug = process.env.NEXT_PUBLIC_ECOMMERCE_STORE_SLUG?.trim() || 'carxen';
    const { data: store } = await supabase
      .from('ecommerce_stores')
      .select('id, settings')
      .eq('slug', storeSlug)
      .maybeSingle();

    if (store) {
      if (store.settings && typeof store.settings === 'object') {
        storeShippingConfig = (store.settings as any)?.storefront?.shipping || null;
      }

      const { data: campaigns } = await supabase
        .from('ecommerce_campaigns')
        .select('*')
        .eq('storeId', store.id);

      if (campaigns) {
        const now = new Date();
        const validCampaigns = campaigns.filter((camp: any) => {
          const status = String(camp.status || '').toUpperCase();
          if (status !== 'ACTIVE') return false;
          if (camp.startsAt && new Date(camp.startsAt) > now) return false;
          if (camp.endsAt && new Date(camp.endsAt) < now) return false;
          if (camp.usageLimit && camp.usageCount && Number(camp.usageCount) >= Number(camp.usageLimit)) return false;
          return true;
        });

        dynamicCoupons = validCampaigns.map((camp: any) => {
          const rules = camp.audienceRules && typeof camp.audienceRules === 'object' ? camp.audienceRules : {};
          return {
            code: camp.code,
            name: camp.name,
            type: camp.discountType === 'PERCENTAGE' || camp.discountType === 'Percentage' ? 'Percentage' : 'Fixed amount',
            value: Number(camp.discountValue) || 0,
            maxDiscountAmount: camp.maxDiscountAmount ? Number(camp.maxDiscountAmount) : null,
            status: 'Active',
            minimumOrder: Number(camp.minimumOrderAmount) || 0,
            audience: camp.audience || 'All customers',
            targetWholesaleBuyerId: rules.targetWholesaleBuyerId || null,
            targetWholesaleBuyerName: rules.targetWholesaleBuyerName || null,
            targetWholesaleBuyerEmail: rules.targetWholesaleBuyerEmail || null,
            description: rules.description || camp.name,
          };
        });
      }
    }
  } catch {
    // Non-fatal, predefined static coupons will validate
  }

  // Authoritative Coupon Validation
  let couponDiscount = 0;
  let appliedCoupon: string | null = null;
  let couponName: string | null = null;

  if (params.couponCode && params.couponCode.trim()) {
    const code = params.couponCode.trim().toUpperCase();
    const couponValidation = validateCoupon(code, subtotal, params.buyerContext, dynamicCoupons);

    if (!couponValidation.valid) {
      throw new Error(couponValidation.error || `Coupon "${code}" is invalid or expired.`);
    }

    couponDiscount = couponValidation.discountAmount;
    appliedCoupon = code;
    couponName = couponValidation.coupon?.name || code;
  }

  // Authoritative Shipping, 3PL Weight-Slab, Bulky Surcharge & COD Fee Calculation
  const b2c = storeShippingConfig?.b2c;
  const thirdPartyCfg = storeShippingConfig?.thirdPartyLogistics;
  const isThirdPartyMode = Boolean(thirdPartyCfg && thirdPartyCfg.mode !== 'in_house');
  const useLive3plRates = Boolean(isThirdPartyMode && thirdPartyCfg?.rateMode === 'live_carrier_rates');

  const staticStandardFee = typeof b2c?.standardFee === 'number' ? b2c.standardFee : 99;
  const freeThreshold = typeof b2c?.freeDeliveryThreshold === 'number' ? b2c.freeDeliveryThreshold : 1499;
  const expressEnabled = b2c?.expressAirEnabled !== false;
  const staticExpressFee = typeof b2c?.expressAirFee === 'number' ? b2c.expressAirFee : 199;
  const codHandlingFee = typeof b2c?.codHandlingFee === 'number' ? Math.max(0, b2c.codHandlingFee) : 0;

  const totalChargeableWeightKg = lineItems.reduce((sum, item) => sum + (item.chargeableWeightKg ?? 0.5 * item.quantity), 0);
  const weightSlabs500g = Math.max(1, Math.ceil((totalChargeableWeightKg * 1000) / 500));
  const ratePer500g = typeof thirdPartyCfg?.ratePer500g === 'number' ? thirdPartyCfg.ratePer500g : 65;
  const expressMult =
    typeof thirdPartyCfg?.expressMultiplier === 'number' && thirdPartyCfg.expressMultiplier >= 1
      ? thirdPartyCfg.expressMultiplier
      : 1.75;

  const standardFee = useLive3plRates
    ? ratePer500g > 0
      ? Math.round(weightSlabs500g * ratePer500g)
      : typeof thirdPartyCfg?.fallbackStandardFee === 'number'
        ? thirdPartyCfg.fallbackStandardFee
        : staticStandardFee
    : staticStandardFee;

  const expressFee = useLive3plRates
    ? standardFee > 0
      ? Math.round(standardFee * expressMult)
      : typeof thirdPartyCfg?.fallbackExpressFee === 'number'
        ? thirdPartyCfg.fallbackExpressFee
        : staticExpressFee
    : staticExpressFee;

  const bulky = storeShippingConfig?.bulky;
  const bulkyEnabled = bulky?.enabled !== false;
  const bulkyFee = typeof bulky?.fee === 'number' ? bulky.fee : 250;
  const bulkyCategories: string[] = Array.isArray(bulky?.categories)
    ? bulky.categories
    : ['Seat Covers', '7D & All-Weather Floor Mats', 'Boot & Trunk Liners'];

  const hasBulkyItems = bulkyEnabled && lineItems.some((item) => {
    const cat = (item.category || '').trim().toLowerCase();
    const name = (item.name || '').trim().toLowerCase();
    return bulkyCategories.some((bc) => {
      const bcl = bc.trim().toLowerCase();
      return Boolean(bcl && ((cat && (cat.includes(bcl) || bcl.includes(cat))) || name.includes(bcl)));
    });
  });
  const bulkySurcharge = hasBulkyItems ? bulkyFee : 0;

  const discountedProductSubtotal = Math.max(0, subtotal - couponDiscount);
  const isEligibleForFreeStandard = freeThreshold > 0
    ? discountedProductSubtotal >= freeThreshold
    : false;

  const requestedSpeed = expressEnabled && params.shippingSpeed === 'exp' ? 'exp' : 'std';
  const baseShippingCost =
    requestedSpeed === 'exp'
      ? expressFee
      : isEligibleForFreeStandard
      ? 0
      : standardFee;

  const codFee = params.paymentMethod === 'cod' ? codHandlingFee : 0;
  const shippingCost = baseShippingCost + bulkySurcharge + codFee;
  const finalTotal = Math.max(0, discountedProductSubtotal + shippingCost);
  const amountInPaise = Math.round(finalTotal * 100);

  return {
    subtotal,
    couponDiscount,
    shippingCost,
    baseShippingCost,
    bulkySurcharge,
    codFee,
    finalTotal,
    amountInPaise,
    appliedCoupon,
    couponName,
    lineItems,
  };
}