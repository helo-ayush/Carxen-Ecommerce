import { NextResponse } from 'next/server';
import { getPostgresPool } from '@/lib/server/pg-supabase-adapter';

const STORE_SLUG = process.env.NEXT_PUBLIC_ECOMMERCE_STORE_SLUG?.trim() || 'carxen';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { totalWeightKg = 0.5, subtotal = 0 } = body || {};

    let shippingCfg: Record<string, any> = {};
    if (process.env.DATABASE_URL || process.env.DIRECT_URL) {
      const pool = getPostgresPool();
      const res = await pool.query(
        'SELECT settings FROM ecommerce_stores WHERE slug = $1 LIMIT 1',
        [STORE_SLUG],
      );
      const settings = res.rows[0]?.settings;
      if (settings && typeof settings === 'object' && settings.storefront?.shipping) {
        shippingCfg = settings.storefront.shipping;
      }
    }

    const b2c = shippingCfg.b2c || {};
    const tpl = shippingCfg.thirdPartyLogistics || { mode: 'in_house', rateMode: 'static_rules' };
    const staticStd = typeof b2c.standardFee === 'number' ? b2c.standardFee : 99;
    const staticExp = typeof b2c.expressAirFee === 'number' ? b2c.expressAirFee : 199;
    const freeThreshold = typeof b2c.freeDeliveryThreshold === 'number' ? b2c.freeDeliveryThreshold : 1499;

    const useLive3pl = tpl.mode !== 'in_house' && tpl.rateMode === 'live_carrier_rates';
    const slabs = Math.max(1, Math.ceil((Math.max(0.5, Number(totalWeightKg) || 0.5) * 1000) / 500));
    const standardFee = useLive3pl
      ? typeof tpl.ratePer500g === 'number' && tpl.ratePer500g > 0
        ? Math.round(slabs * tpl.ratePer500g)
        : typeof tpl.fallbackStandardFee === 'number'
          ? tpl.fallbackStandardFee
          : staticStd
      : staticStd;
    const expressFee = useLive3pl
      ? Math.round(standardFee * (typeof tpl.expressMultiplier === 'number' && tpl.expressMultiplier >= 1 ? tpl.expressMultiplier : 1.75))
      : staticExp;

    const freeStandardEligible = freeThreshold > 0 && Number(subtotal) >= freeThreshold;

    return NextResponse.json({
      mode: tpl.mode || 'in_house',
      provider: tpl.provider || 'delhivery',
      providerLabel: tpl.providerLabel || 'Delhivery',
      rateMode: tpl.rateMode || 'static_rules',
      standardFee: freeStandardEligible ? 0 : standardFee,
      expressFee,
      freeStandardEligible,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to calculate shipping quote.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
