import type { Product } from '@/data/products';
import { isCustomFit } from '@/data/products';

export type StorefrontCollection = 'all' | 'new' | 'bestsellers';
export type CollectionSelectionMode = 'auto' | 'pinned_and_auto' | 'manual';
export type BestSellerRankingMode = 'balanced' | 'sales' | 'rating';

export interface NewArrivalsCollectionConfig {
  mode?: CollectionSelectionMode;
  windowDays?: number;
  maxItems?: number;
  hideOutOfStock?: boolean;
  pinnedProductIds?: string[];
  excludedProductIds?: string[];
}

export interface BestSellersCollectionConfig {
  mode?: CollectionSelectionMode;
  rankingMode?: BestSellerRankingMode;
  minSoldCount?: number;
  minPrice?: number;
  maxItems?: number;
  hideOutOfStock?: boolean;
  pinnedProductIds?: string[];
  excludedProductIds?: string[];
}

const DEFAULT_NEW_ARRIVAL_WINDOW_DAYS = 30;
const NEW_TAG_PATTERN = /^(new(\s+arrivals?)?|just\s+in|latest(\s+drop)?)$/i;
const BESTSELLER_TAG_PATTERN = /^(best\s*sellers?|top\s*rated|most\s*popular|featured)$/i;

function getProductSkuCandidate(product: Product): string | undefined {
  const rec = product as unknown as { sku?: string; partNo?: string };
  return rec.sku || rec.partNo;
}

function matchesConfigIdList(product: Product, ids?: string[]): boolean {
  if (!Array.isArray(ids) || ids.length === 0) return false;
  const set = new Set(ids.map((v) => String(v).trim().toLowerCase()).filter(Boolean));
  if (set.has(String(product.id).toLowerCase())) return true;
  const sku = getProductSkuCandidate(product);
  if (sku && set.has(sku.trim().toLowerCase())) return true;
  if (Array.isArray(product.colors)) {
    return product.colors.some(
      (c) =>
        (c.variantId !== undefined && set.has(String(c.variantId).toLowerCase())) ||
        (c.variantSku && set.has(c.variantSku.trim().toLowerCase())),
    );
  }
  return false;
}

function getPinnedIndex(product: Product, pinnedIds?: string[]): number {
  if (!Array.isArray(pinnedIds) || pinnedIds.length === 0) return -1;
  const normalized = pinnedIds.map((v) => String(v).trim().toLowerCase());
  const idStr = String(product.id).toLowerCase();
  const skuStr = getProductSkuCandidate(product)?.trim().toLowerCase();
  return normalized.findIndex(
    (entry) =>
      entry === idStr ||
      (skuStr && entry === skuStr) ||
      Boolean(
        product.colors?.some(
          (c) =>
            (c.variantId !== undefined && String(c.variantId).toLowerCase() === entry) ||
            (c.variantSku && c.variantSku.trim().toLowerCase() === entry),
        ),
      ),
  );
}

export function parsePublishedMs(publishedAt?: string | null): number {
  if (!publishedAt) return 0;
  const ms = Date.parse(publishedAt);
  return Number.isFinite(ms) ? ms : 0;
}

export function hasMatchingTag(product: Product, pattern: RegExp): boolean {
  if (!Array.isArray(product.tags)) return false;
  return product.tags.some((t) => pattern.test(t.trim()));
}

/**
 * True when a product qualifies as a New Arrival:
 * - Explicitly flagged `isNew` in VEDA ERP
 * - Tagged "New" / "New Arrival" / "Just In"
 * - Or published within the last 30 days
 */
export function isProductNewArrival(
  product: Product,
  nowMs: number = Date.now(),
  windowDays: number = DEFAULT_NEW_ARRIVAL_WINDOW_DAYS,
): boolean {
  if (product.nw === 1) return true;
  if (hasMatchingTag(product, NEW_TAG_PATTERN)) return true;
  const pubMs = parsePublishedMs(product.publishedAt);
  const windowMs = Math.max(1, windowDays) * 24 * 60 * 60 * 1000;
  return pubMs > 0 && nowMs - pubMs <= windowMs;
}

/**
 * Sorts products strictly newest-first:
 * 1. Latest publishedAt timestamp descending
 * 2. Explicit `isNew` flag
 * 3. Highest product publicId descending
 */
export function compareNewArrivals(a: Product, b: Product): number {
  const aMs = parsePublishedMs(a.publishedAt);
  const bMs = parsePublishedMs(b.publishedAt);
  if (bMs !== aMs) return bMs - aMs;
  const aFlag = (a.nw ?? 0) + (hasMatchingTag(a, NEW_TAG_PATTERN) ? 1 : 0);
  const bFlag = (b.nw ?? 0) + (hasMatchingTag(b, NEW_TAG_PATTERN) ? 1 : 0);
  if (bFlag !== aFlag) return bFlag - aFlag;
  return b.id - a.id;
}

/**
 * Real Best-Seller score driven by live store telemetry + VEDA ERP merchandising:
 * - Confirmed non-cancelled order units (`soldCount`)
 * - VEDA ERP `topRank` (#1, #2, #3...)
 * - "Best Seller" / "Top Rated" tag
 * - VEDA ERP `isSpotlight` flag
 * - Verified customer reviews & star ratings
 */
export function computeBestSellerScore(
  product: Product,
  rankingMode: BestSellerRankingMode = 'balanced',
): number {
  let score = 0;
  const salesWeight = rankingMode === 'sales' ? 160 : rankingMode === 'rating' ? 60 : 100;
  const ratingWeight = rankingMode === 'rating' ? 35 : rankingMode === 'sales' ? 10 : 18;

  if (product.soldCount && product.soldCount > 0) {
    score += product.soldCount * salesWeight;
  }
  if (product.top !== undefined && product.top !== null) {
    score += Math.max(25, 200 - product.top * 15);
  }
  if (hasMatchingTag(product, BESTSELLER_TAG_PATTERN)) {
    score += 90;
  }
  if (product.spot === 1) {
    score += 75;
  }
  if (product.rv > 0) {
    score += product.rv * Math.max(1, product.r || 0) * ratingWeight;
  }
  return score;
}

/**
 * Curated fallback score used ONLY when a brand-new store has zero live orders,
 * zero reviews, and zero explicit spotlight/topRank flags yet.
 */
function computeFlagshipFallbackScore(product: Product): number {
  let score = 0;
  if (isCustomFit(product)) score += 45;
  if (product.s && product.s.trim().length > 0) score += 20;
  if (product.o && product.o > product.p) {
    score += Math.round(((product.o - product.p) / product.o) * 40);
  }
  if (product.p >= 2500) score += 15;
  return score;
}

/**
 * Returns the IDs (in ranked order) of products belonging to the Best Sellers collection.
 * Uses real sales/reviews/VEDA flags first; falls back gracefully to curated flagship picks
 * when a store is brand-new so Best Sellers is always distinct and meaningful.
 */
export function resolveBestSellerRankMap(
  allProducts: Product[],
  config?: BestSellersCollectionConfig,
): Map<number, number> {
  const rankMap = new Map<number, number>();
  if (allProducts.length === 0) return rankMap;

  const mode = config?.mode ?? 'auto';
  const rankingMode = config?.rankingMode ?? 'balanced';
  const minSoldCount = config?.minSoldCount ?? 0;
  const minPrice = config?.minPrice ?? 0;
  const maxItems = config?.maxItems && config.maxItems > 0 ? config.maxItems : undefined;
  const hideOutOfStock = Boolean(config?.hideOutOfStock);
  const pinnedIds = config?.pinnedProductIds ?? [];

  const eligible = allProducts.filter((p) => {
    if (matchesConfigIdList(p, config?.excludedProductIds)) return false;
    if (hideOutOfStock && p.inStock === false) return false;
    return true;
  });

  const pinnedEntries = eligible
    .map((p) => ({ p, pinIdx: getPinnedIndex(p, pinnedIds) }))
    .filter((x) => x.pinIdx >= 0)
    .sort((a, b) => a.pinIdx - b.pinIdx)
    .map((x) => x.p);

  if (mode === 'manual') {
    const limited = maxItems ? pinnedEntries.slice(0, maxItems) : pinnedEntries;
    limited.forEach((p, idx) => rankMap.set(p.id, idx + 1));
    return rankMap;
  }

  const pinnedSet = new Set(pinnedEntries.map((p) => p.id));
  const autoPool = eligible.filter((p) => {
    if (pinnedSet.has(p.id)) return false;
    if (minSoldCount > 0 && (p.soldCount ?? 0) < minSoldCount) return false;
    if (minPrice > 0 && p.p < minPrice) return false;
    return true;
  });

  const withSignal = autoPool
    .map((p) => ({ p, score: computeBestSellerScore(p, rankingMode) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.p.rv - a.p.rv || b.p.r - a.p.r || a.p.id - b.p.id)
    .map((entry) => entry.p);

  let autoRanked: Product[] = withSignal;
  if (autoRanked.length === 0 && pinnedEntries.length === 0) {
    // Brand-new store fallback: pick top flagship subset (never an identical unfiltered dump)
    const cap =
      maxItems ??
      (autoPool.length <= 2
        ? autoPool.length
        : Math.max(2, Math.min(8, Math.ceil(autoPool.length * 0.65))));

    autoRanked = autoPool
      .map((p) => ({ p, score: computeFlagshipFallbackScore(p) }))
      .sort((a, b) => b.score - a.score || b.p.p - a.p.p || a.p.id - b.p.id)
      .slice(0, cap)
      .map((entry) => entry.p);
  }

  const combined = mode === 'pinned_and_auto' ? [...pinnedEntries, ...autoRanked] : [...autoRanked, ...pinnedEntries];
  const finalRows = maxItems ? combined.slice(0, maxItems) : combined;
  finalRows.forEach((p, idx) => rankMap.set(p.id, idx + 1));
  return rankMap;
}

/**
 * Returns the set of product IDs that belong to the New Arrivals collection.
 */
export function resolveNewArrivalIdSet(
  allProducts: Product[],
  nowMs: number = Date.now(),
  config?: NewArrivalsCollectionConfig,
): Set<number> {
  const mode = config?.mode ?? 'auto';
  const windowDays = config?.windowDays ?? DEFAULT_NEW_ARRIVAL_WINDOW_DAYS;
  const maxItems = config?.maxItems && config.maxItems > 0 ? config.maxItems : undefined;
  const hideOutOfStock = Boolean(config?.hideOutOfStock);
  const pinnedIds = config?.pinnedProductIds ?? [];

  const eligible = allProducts.filter((p) => {
    if (matchesConfigIdList(p, config?.excludedProductIds)) return false;
    if (hideOutOfStock && p.inStock === false) return false;
    return true;
  });

  const pinned = eligible
    .map((p) => ({ p, pinIdx: getPinnedIndex(p, pinnedIds) }))
    .filter((x) => x.pinIdx >= 0)
    .sort((a, b) => a.pinIdx - b.pinIdx)
    .map((x) => x.p);

  if (mode === 'manual') {
    const limited = maxItems ? pinned.slice(0, maxItems) : pinned;
    return new Set(limited.map((p) => p.id));
  }

  const pinnedSet = new Set(pinned.map((p) => p.id));
  const autoQualified = eligible
    .filter((p) => !pinnedSet.has(p.id) && isProductNewArrival(p, nowMs, windowDays))
    .sort(compareNewArrivals);

  let combined: Product[];
  if (autoQualified.length > 0 || pinned.length > 0) {
    combined = mode === 'pinned_and_auto' ? [...pinned, ...autoQualified] : [...autoQualified, ...pinned];
  } else {
    // Fallback if all catalog items are older than windowDays & none flagged isNew:
    const latestCap = maxItems ?? Math.max(1, Math.min(8, Math.ceil(eligible.length * 0.5)));
    combined = [...eligible].sort(compareNewArrivals).slice(0, latestCap);
  }

  const finalRows = maxItems ? combined.slice(0, maxItems) : combined;
  return new Set(finalRows.map((p) => p.id));
}
