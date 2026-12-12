import { createClient } from '@supabase/supabase-js';
import { unstable_cache } from 'next/cache';
import { getSupabaseAdmin } from '@/lib/server/supabase-admin';
import { normalizeHostedImageUrl } from '@/lib/image-url';
import type {
  Product,
  ProductArtKey,
  ProductCategory,
  ProductColor,
  ProductSeries,
  ProductTintOption,
} from '@/data/products';
import type { StorefrontCategory, StorefrontProductsResponse } from './types';
import {
  categoryArtKey,
  categoryLabel as resolveCategoryLabel,
  isMatCategory,
  isSeatCategory,
  normalizeCategoryKey,
  slugifyCategory,
} from './categories';

type StoreId = string | number;

export interface EcommerceStoreRow {
  id: StoreId;
  slug: string;
  isPublic: boolean;
  settings?: Record<string, unknown>;
}

export interface EcommerceProductRow {
  id: string;
  publicId: number | string;
  storeId: StoreId;
  itemMasterId?: string | null;
  categoryId?: string | null;
  brandId?: string | null;
  slug: string;
  name: string;
  sku?: string | null;
  categoryKey: string;
  categoryLabel: string | null;
  series: string;
  price: number | string;
  originalPrice: number | string | null;
  rating: number | string;
  reviewCount: number | string;
  artKey: string;
  topRank: number | string | null;
  isNew: boolean;
  isSpotlight: boolean;
  isPickup: boolean;
  description: string;
  specifications: unknown;
  tintOptions: unknown;
  fitment: unknown;
  installation?: unknown;
  isCustomFit: boolean;
  status: string;
  publishedAt: string | null;
  updatedAt: string | null;
  images?: unknown;
  tags?: unknown;
  colors?: unknown;
  isCombo?: boolean;
  comboItems?: unknown;
  wholesalePrice?: number | string | null;
  b2bMoq?: number | string | null;
  taxCategory?: string | null;
  taxRate?: number | string | null;
  wholesaleTaxCategory?: string | null;
  wholesaleTaxRate?: number | string | null;
  discountLimitQty?: number | string | null;
  packageDimensions?: string | null;
  unitDimensions?: string | null;
  unitWeight?: number | string | null;
  unitWeightUom?: string | null;
  innerBoxDimensions?: string | null;
  innerBoxWeight?: number | string | null;
  innerBoxWeightUom?: string | null;
  unitsPerInnerBox?: number | string | null;
  enforceInnerBoxMultiples?: boolean | null;
  masterCartonDimensions?: string | null;
  unitsPerMasterCarton?: number | string | null;
  masterCartonWeightKg?: number | string | null;
  enforceCartonMultiples?: boolean | null;
}

export class CatalogConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogConfigurationError';
  }
}

export class CatalogNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogNotFoundError';
  }
}

class CatalogDatabaseError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = 'CatalogDatabaseError';
  }
}

const PRODUCT_COLUMNS = [
  'id',
  'publicId',
  'storeId',
  'itemMasterId',
  'categoryId',
  'brandId',
  'slug',
  'name',
  'sku',
  'categoryKey',
  'categoryLabel',
  'series',
  'price',
  'originalPrice',
  'rating',
  'reviewCount',
  'artKey',
  'topRank',
  'isNew',
  'isSpotlight',
  'isPickup',
  'description',
  'specifications',
  'tintOptions',
  'fitment',
  'isCustomFit',
  'status',
  'publishedAt',
  'updatedAt',
  'images',
  'tags',
  'colors',
  'installation',
  'isCombo',
  'comboItems',
  'wholesalePrice',
  'b2bMoq',
  'taxCategory',
  'taxRate',
].join(', ');

const ART_KEYS = ['seat', 'mats', 'wheel', 'pillow', 'arm', 'trunk'] as const;
const MAX_MAIN_NAV_GROUPS = 3;

function getCatalogConfig() {
  const storeSlug = process.env.NEXT_PUBLIC_ECOMMERCE_STORE_SLUG?.trim() || 'carxen';
  return { storeSlug };
}

function asFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function asCategory(value: unknown): ProductCategory {
  return normalizeCategoryKey(value);
}

function asSeries(value: unknown): ProductSeries {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return '';
    return trimmed;
  }
  return '';
}

function isImageUrl(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      trimmed.startsWith('http://') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('/') ||
      trimmed.startsWith('data:image')
    ) {
      return normalizeHostedImageUrl(trimmed);
    }
  }
  return undefined;
}

function asArtKey(value: unknown, category?: ProductCategory | null): ProductArtKey {
  if (typeof value === 'string' && ART_KEYS.includes(value as ProductArtKey)) {
    return value as ProductArtKey;
  }
  return categoryArtKey(category ?? 'accessories') as ProductArtKey;
}

function asSpecifications(value: unknown): [string, string][] {
  if (Array.isArray(value)) {
    const specifications: [string, string][] = [];
    for (const item of value) {
      if (Array.isArray(item) && item.length >= 2) {
        const key = asNonEmptyString(item[0]);
        const label = asNonEmptyString(item[1]);
        if (key && label) specifications.push([key, label]);
      }
    }
    return specifications;
  }

  if (value && typeof value === 'object') {
    if ('items' in value && Array.isArray((value as Record<string, unknown>).items)) {
      return asSpecifications((value as Record<string, unknown>).items);
    }
    const specifications: [string, string][] = [];
    for (const [k, v] of Object.entries(value)) {
      if (
        k === 'discountLimitQty' ||
        k === 'packageDimensions' ||
        k === 'unitDimensions' ||
        k === 'unitWeight' ||
        k === 'unitWeightUom' ||
        k === 'unitDimensionUom' ||
        k === 'innerBoxDimensions' ||
        k === 'innerBoxWeight' ||
        k === 'innerBoxWeightUom' ||
        k === 'innerBoxDimensionUom' ||
        k === 'unitsPerInnerBox' ||
        k === 'enforceInnerBoxMultiples' ||
        k === 'masterCartonId' ||
        k === 'masterCartonName' ||
        k === 'masterCartonDimensions' ||
        k === 'masterCartonDimensionUom' ||
        k === 'unitsPerMasterCarton' ||
        k === 'masterCartonWeightKg' ||
        k === 'enforceCartonMultiples' ||
        k === 'items' ||
        k === 'isCustomProduct' ||
        k === 'manualStock' ||
        k === 'manualReorderPoint' ||
        k === 'wholesaleTier2Qty' ||
        k === 'wholesaleTier2Discount' ||
        k === 'wholesaleTier3Qty' ||
        k === 'wholesaleTier3Discount' ||
        k === 'descriptionBlocks'
      )
        continue;
      const key = asNonEmptyString(k);
      const label = asNonEmptyString(v);
      if (key && label) specifications.push([key, label]);
    }
    return specifications;
  }

  return [];
}

function asTintOptions(value: unknown): ProductTintOption[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const options: ProductTintOption[] = [];
  for (const item of value) {
    if (Array.isArray(item) && item.length >= 3) {
      const label = asNonEmptyString(item[0]);
      const filter = asNonEmptyString(item[1]);
      const color = asNonEmptyString(item[2]);
      if (label && filter && color) options.push([label, filter, color]);
      continue;
    }

    if (item && typeof item === 'object') {
      const option = item as Record<string, unknown>;
      const label = asNonEmptyString(option.label ?? option.name);
      const filter = asNonEmptyString(option.filter ?? option.cssFilter);
      const color = asNonEmptyString(option.color ?? option.hex);
      if (label && filter && color) options.push([label, filter, color]);
    }
  }

  return options.length > 0 ? options : undefined;
}

function asColors(value: unknown): ProductColor[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const colors: ProductColor[] = [];
  for (const item of value) {
    if (item && typeof item === 'object') {
      const option = item as Record<string, unknown>;
      const name = asNonEmptyString(option.name ?? option.label);
      const hex = asNonEmptyString(option.hex ?? option.color);
      const filter = asNonEmptyString(option.filter ?? option.cssFilter);
      const images = Array.isArray(option.images)
        ? (option.images as unknown[])
            .map((img) => normalizeHostedImageUrl(String(img)))
            .filter((img) => img.length > 0)
        : undefined;
      if (name && hex) {
        colors.push({
          name,
          hex,
          ...(filter ? { filter } : {}),
          ...(images && images.length > 0 ? { images } : {}),
        });
      }
    }
  }

  return colors.length > 0 ? colors : undefined;
}

function resolveCustomProductAvailability(
  row: EcommerceProductRow,
  committedQty: number,
  factoryStock?: { onHand: number; isInactive: boolean } | null,
): { isCustomProduct: boolean; stockCount: number | null; inStock: boolean } {
  const specs =
    row.specifications && typeof row.specifications === 'object' && !Array.isArray(row.specifications)
      ? (row.specifications as Record<string, unknown>)
      : null;

  if (row.itemMasterId) {
    if (factoryStock?.isInactive) {
      return { isCustomProduct: false, stockCount: 0, inStock: false };
    }
    const enforceFactoryStock = specs?.enforceFactoryStock === true;
    const available = factoryStock
      ? Math.max(0, Math.floor(factoryStock.onHand) - Math.max(0, committedQty))
      : null;
    if (enforceFactoryStock && available !== null) {
      return {
        isCustomProduct: false,
        stockCount: available,
        inStock: available > 0,
      };
    }
    return {
      isCustomProduct: false,
      stockCount: available !== null && available > 0 ? available : null,
      inStock: true,
    };
  }
  const isCustom = Boolean(
    specs && (specs.isCustomProduct === true || (specs.isCustomProduct !== false && specs.manualStock !== undefined)),
  );
  if (!isCustom || !specs) {
    return { isCustomProduct: false, stockCount: null, inStock: true };
  }
  const rawStock = specs.manualStock;
  const parsed = typeof rawStock === 'number' ? rawStock : typeof rawStock === 'string' ? parseInt(rawStock, 10) : 0;
  const onHand = Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0;
  const available = Math.max(0, onHand - Math.max(0, committedQty));
  return {
    isCustomProduct: true,
    stockCount: available,
    inStock: available > 0,
  };
}

function mapProductRow(
  row: EcommerceProductRow,
  isWholesale?: boolean,
  wholesaleTier?: 'tier1' | 'tier2',
  reviewAggregate?: { sum: number; count: number },
  customCommittedQty: number = 0,
  soldCount: number = 0,
  factoryStock?: { onHand: number; isInactive: boolean } | null,
): Product | null {
  const id = asFiniteNumber(row.publicId) ?? 1;
  const name = asNonEmptyString(row.name) || 'CarXen Accessory';
  const category = asCategory(row.categoryKey);
  const series = asSeries(row.series);
  const rawPrice = asFiniteNumber(row.price);
  const price = rawPrice !== null && rawPrice >= 0 ? rawPrice : 999;
  // Ratings come only from published reviews — never from stored marketing values.
  const reviewCount = reviewAggregate?.count ?? 0;
  const rating = reviewCount > 0
    ? Math.min(5, Math.max(0, reviewAggregate!.sum / reviewCount))
    : 0;
  const artKey = asArtKey(row.artKey, category);
  const rawImages = Array.isArray(row.images)
    ? (row.images as unknown[])
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map((v) => normalizeHostedImageUrl(v))
    : [];
  const imageUrl = rawImages[0] || isImageUrl(row.artKey);
  const images = rawImages.length > 0 ? rawImages : (imageUrl ? [imageUrl] : []);
  const rawTags = Array.isArray(row.tags)
    ? (row.tags as unknown[]).filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : [];
  const isCustomFit =
    typeof row.isCustomFit === 'boolean'
      ? row.isCustomFit
      : isSeatCategory(category) || isMatCategory(category);
  const tags = rawTags;
  const description = asNonEmptyString(row.description) ?? '';
  const specifications = asSpecifications(row.specifications);

  const originalPrice =
    row.originalPrice === null || row.originalPrice === undefined
      ? undefined
      : asFiniteNumber(row.originalPrice) ?? undefined;
  const topRank =
    row.topRank === null || row.topRank === undefined
      ? undefined
      : asFiniteNumber(row.topRank) ?? undefined;
  const slug =
    asNonEmptyString(row.slug) ||
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
  const categoryLabel =
    resolveCategoryLabel(category, asNonEmptyString(row.categoryLabel));
  const colors = asColors(row.colors);
  const tintOptions = asTintOptions(row.colors) || asTintOptions(row.tintOptions);
  const specsObj = row.specifications && typeof row.specifications === 'object' && !Array.isArray(row.specifications)
    ? (row.specifications as Record<string, unknown>)
    : {};

  const packageDimensions = (() => {
    if (typeof specsObj.packageDimensions === 'string' && specsObj.packageDimensions.trim()) {
      return specsObj.packageDimensions.trim();
    }
    if (typeof (row as any).packageDimensions === 'string' && (row as any).packageDimensions.trim()) {
      return (row as any).packageDimensions.trim();
    }
    if (specifications) {
      const item = specifications.find(([k]) => /dimension/i.test(k));
      if (item && item[1]?.trim()) return item[1].trim();
    }
    return null;
  })();

  const unitDimensions = (() => {
    if (typeof specsObj.unitDimensions === 'string' && specsObj.unitDimensions.trim()) return specsObj.unitDimensions.trim();
    if (typeof (row as any).unitDimensions === 'string' && (row as any).unitDimensions.trim()) return (row as any).unitDimensions.trim();
    return null;
  })();

  const unitWeight = (() => {
    const w = specsObj.unitWeight ?? (row as any).unitWeight;
    return asFiniteNumber(w);
  })();
  const unitWeightUom = asNonEmptyString(specsObj.unitWeightUom ?? (row as any).unitWeightUom) || 'kg';

  const innerBoxDimensions = (() => {
    if (typeof specsObj.innerBoxDimensions === 'string' && specsObj.innerBoxDimensions.trim()) return specsObj.innerBoxDimensions.trim();
    if (typeof (row as any).innerBoxDimensions === 'string' && (row as any).innerBoxDimensions.trim()) return (row as any).innerBoxDimensions.trim();
    return packageDimensions;
  })();

  const innerBoxWeight = (() => {
    const w = specsObj.innerBoxWeight ?? (row as any).innerBoxWeight;
    return asFiniteNumber(w);
  })();
  const innerBoxWeightUom = asNonEmptyString(specsObj.innerBoxWeightUom ?? (row as any).innerBoxWeightUom) || 'kg';

  const masterCartonDimensions = (() => {
    if (typeof specsObj.masterCartonDimensions === 'string' && specsObj.masterCartonDimensions.trim()) return specsObj.masterCartonDimensions.trim();
    if (typeof (row as any).masterCartonDimensions === 'string' && (row as any).masterCartonDimensions.trim()) return (row as any).masterCartonDimensions.trim();
    return null;
  })();

  const unitsPerMasterCarton = (() => {
    const u = specsObj.unitsPerMasterCarton ?? (row as any).unitsPerMasterCarton;
    const num = asFiniteNumber(u);
    return num && num > 0 ? Math.floor(num) : null;
  })();

  const masterCartonWeightKg = (() => {
    const w = specsObj.masterCartonWeightKg ?? (row as any).masterCartonWeightKg;
    return asFiniteNumber(w);
  })();

  const enforceCartonMultiples = Boolean(specsObj.enforceCartonMultiples ?? (row as any).enforceCartonMultiples);
  const unitsPerInnerBox = (() => {
    const raw = specsObj.unitsPerInnerBox ?? (row as any).unitsPerInnerBox;
    const n = asFiniteNumber(raw);
    return n !== null && n > 0 ? Math.floor(n) : undefined;
  })();
  const enforceInnerBoxMultiples = Boolean(specsObj.enforceInnerBoxMultiples ?? (row as any).enforceInnerBoxMultiples);
  const descriptionBlocks = Array.isArray(specsObj.descriptionBlocks)
    ? (specsObj.descriptionBlocks as Product['descriptionBlocks'])
    : undefined;

  const resolvedTaxRate = (() => {
    const raw = asFiniteNumber(row.taxRate) ?? asFiniteNumber(specsObj.taxRate);
    return raw !== null && raw >= 0 ? raw : 18;
  })();
  const resolvedWholesaleTaxRate = (() => {
    const rawWs = asFiniteNumber(row.wholesaleTaxRate) ?? asFiniteNumber(specsObj.wholesaleTaxRate);
    return rawWs !== null && rawWs >= 0 ? rawWs : resolvedTaxRate;
  })();
  const resolvedTaxCategory = asNonEmptyString(row.taxCategory) ?? asNonEmptyString(specsObj.taxCategory) ?? `GST_${resolvedTaxRate}`;

  return {
    id,
    n: name,
    c: category,
    s: series,
    p: price,
    ...(originalPrice && originalPrice > price ? { o: originalPrice } : {}),
    r: rating,
    rv: reviewCount,
    a: artKey,
    ...(imageUrl ? { image: imageUrl } : {}),
    ...(images.length > 0 ? { images } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(topRank !== undefined ? { top: topRank } : {}),
    ...(row.isNew ? { nw: 1 } : {}),
    ...(row.isSpotlight ? { spot: 1 } : {}),
    ...(row.isPickup ? { pk: 1 } : {}),
    d: description,
    ...(descriptionBlocks && descriptionBlocks.length > 0 ? { descriptionBlocks } : {}),
    sp: specifications,
    packageDimensions,
    unitDimensions,
    unitWeight,
    unitWeightUom,
    innerBoxDimensions,
    innerBoxWeight,
    innerBoxWeightUom,
    unitsPerInnerBox,
    enforceInnerBoxMultiples,
    masterCartonDimensions,
    unitsPerMasterCarton,
    masterCartonWeightKg,
    enforceCartonMultiples,
    slug,
    categoryId: row.categoryId ?? null,
    categoryLabel,
    ...(colors ? { colors } : {}),
    ...(tintOptions ? { tintOptions } : {}),
    fitment: row.fitment,
    installation: row.installation as any,
    isCombo: Boolean(row.isCombo),
    comboItems: Array.isArray(row.comboItems) ? (row.comboItems as any) : undefined,
    customFit: isCustomFit,
    discountLimitQty: isWholesale
      ? (() => {
          const specLimit = row.specifications && typeof (row.specifications as any).discountLimitQty === 'number'
            ? (row.specifications as any).discountLimitQty
            : null;
          const parsedLimit = asFiniteNumber((row as any).discountLimitQty ?? specLimit);
          return parsedLimit !== null && parsedLimit > 0 ? parsedLimit : null;
        })()
      : null,
    wholesalePrice: isWholesale
      ? (() => {
          const parsed = asFiniteNumber(row.wholesalePrice);
          return parsed !== null && parsed > 0 ? parsed : Math.round(price * 0.6);
        })()
      : undefined,
    b2bMoq: isWholesale
      ? (() => {
          const parsed = asFiniteNumber(row.b2bMoq);
          return parsed !== null && parsed > 0 ? parsed : 5;
        })()
      : undefined,
    wholesaleTier2Qty: isWholesale
      ? (() => {
          const s = row.specifications && typeof row.specifications === 'object' ? (row.specifications as any) : {};
          return asFiniteNumber(s.wholesaleTier2Qty);
        })()
      : undefined,
    wholesaleTier2Discount: isWholesale
      ? (() => {
          const s = row.specifications && typeof row.specifications === 'object' ? (row.specifications as any) : {};
          return asFiniteNumber(s.wholesaleTier2Discount);
        })()
      : undefined,
    wholesaleTier3Qty: isWholesale
      ? (() => {
          const s = row.specifications && typeof row.specifications === 'object' ? (row.specifications as any) : {};
          return asFiniteNumber(s.wholesaleTier3Qty);
        })()
      : undefined,
    wholesaleTier3Discount: isWholesale
      ? (() => {
          const s = row.specifications && typeof row.specifications === 'object' ? (row.specifications as any) : {};
          return asFiniteNumber(s.wholesaleTier3Discount);
        })()
      : undefined,
    taxCategory: resolvedTaxCategory,
    taxRate: resolvedTaxRate,
    wholesaleTaxRate: resolvedWholesaleTaxRate,
    taxBreakdown: isWholesale
      ? (() => {
          const parsed = asFiniteNumber(row.wholesalePrice);
          const wsPrice = parsed !== null && parsed > 0 ? parsed : Math.round(price * 0.6);
          const gstPercent = resolvedWholesaleTaxRate;
          const basePriceExGst = gstPercent > 0 ? Math.round(wsPrice / (1 + gstPercent / 100)) : wsPrice;
          const gstAmount = wsPrice - basePriceExGst;
          return {
            gstPercent,
            basePriceExGst,
            gstAmount,
          };
        })()
      : undefined,
    wholesaleTier: isWholesale ? (wholesaleTier || 'tier1') : undefined,
    publishedAt: row.publishedAt ?? null,
    ...(soldCount > 0 ? { soldCount } : {}),
    ...resolveCustomProductAvailability(row, customCommittedQty, factoryStock),
  };
}

export async function getStorefrontProducts(options?: {
  isWholesale?: boolean;
  wholesaleTier?: 'tier1' | 'tier2';
}): Promise<StorefrontProductsResponse> {
  const { storeSlug } = getCatalogConfig();
  const supabase = getSupabaseAdmin();

  const { data: storeData, error: storeError } = await supabase
    .from('ecommerce_stores')
    .select('id, slug, isPublic, settings')
    .eq('slug', storeSlug)
    .eq('isPublic', true)
    .eq('status', 'PUBLISHED')
    .maybeSingle();

  if (storeError) {
    throw new CatalogDatabaseError('Unable to resolve the public ecommerce store.', storeError);
  }

  const store = storeData as EcommerceStoreRow | null;
  if (!store) {
    throw new CatalogNotFoundError(`No public ecommerce store is configured for "${storeSlug}".`);
  }

  const [{ data: productRows, error: productError }, { data: categoryRows }] = await Promise.all([
    supabase
      .from('ecommerce_products')
      .select(PRODUCT_COLUMNS)
      .eq('storeId', store.id)
      .eq('status', 'PUBLISHED')
      .not('publishedAt', 'is', null)
      .order('topRank', { ascending: true, nullsFirst: false })
      .order('updatedAt', { ascending: false }),
    supabase
      .from('ecommerce_categories')
      .select('id, slug, name, description, artKey, parentId, sortOrder, status')
      .eq('storeId', store.id)
      .eq('status', 'PUBLISHED')
      .order('sortOrder', { ascending: true })
      .order('name', { ascending: true }),
  ]);

  if (productError) {
    throw new CatalogDatabaseError('Unable to load ecommerce products.', productError);
  }

  const rows = (productRows || []) as unknown as EcommerceProductRow[];

  const reviewAggregates = new Map<string, { sum: number; count: number }>();
  const customCommittedByProduct = new Map<string, number>();
  const soldCountByProduct = new Map<string, number>();
  const factoryStockByItemId = new Map<string, { onHand: number; isInactive: boolean }>();

  if (rows.length > 0) {
    // Reviews, orders, custom reservations, and ERP factory bin stock need the service key (RLS-protected).
    // Fetch them in a single parallel batch instead of sequential waterfalls.
    const adminSupabase = getSupabaseAdmin();
    const customProductIds = rows
      .filter((row) => resolveCustomProductAvailability(row, 0).isCustomProduct)
      .map((row) => row.id);
    const customProductIdSet = new Set(customProductIds);
    const factoryItemIds = Array.from(
      new Set(rows.map((r) => r.itemMasterId).filter((id): id is string => typeof id === 'string' && id.trim().length > 0)),
    );
    const trackedProductIds = Array.from(
      new Set([
        ...customProductIds,
        ...rows.filter((r) => Boolean(r.itemMasterId)).map((r) => r.id),
      ]),
    );

    const [{ data: reviewRows }, { data: validOrders }, reservationRes, binBalanceRes, itemMasterRes] = await Promise.all([
      adminSupabase
        .from('ecommerce_reviews')
        .select('productId, rating')
        .eq('storeId', store.id)
        .eq('status', 'PUBLISHED')
        .not('publishedAt', 'is', null),
      adminSupabase
        .from('ecommerce_orders')
        .select('id, fulfillmentStatus')
        .eq('storeId', store.id)
        .neq('status', 'CANCELLED')
        .neq('status', 'REFUNDED'),
      trackedProductIds.length > 0
        ? adminSupabase
            .from('ecommerce_inventory_reservations')
            .select('productId, orderItemId, quantity')
            .eq('storeId', store.id)
            .eq('status', 'ACTIVE')
            .in('productId', trackedProductIds)
        : Promise.resolve({ data: [] as any[] }),
      factoryItemIds.length > 0
        ? adminSupabase
            .from('BinBalance')
            .select('itemId, stockAvailable')
            .in('itemId', factoryItemIds)
        : Promise.resolve({ data: [] as any[] }),
      factoryItemIds.length > 0
        ? adminSupabase
            .from('ItemMaster')
            .select('id, status')
            .in('id', factoryItemIds)
        : Promise.resolve({ data: [] as any[] }),
    ]);

    if (!('error' in itemMasterRes && itemMasterRes.error)) {
      for (const itemId of factoryItemIds) {
        factoryStockByItemId.set(itemId, { onHand: 0, isInactive: true });
      }
    }
    for (const im of (itemMasterRes.data || []) as Array<{ id?: string; status?: string }>) {
      if (!im.id) continue;
      factoryStockByItemId.set(String(im.id), {
        onHand: 0,
        isInactive: String(im.status || 'ACTIVE').toUpperCase() !== 'ACTIVE',
      });
    }
    for (const bal of (binBalanceRes.data || []) as Array<{ itemId?: string; stockAvailable?: number }>) {
      if (!bal.itemId) continue;
      const key = String(bal.itemId);
      const existing = factoryStockByItemId.get(key) || { onHand: 0, isInactive: false };
      existing.onHand += Math.max(0, Number(bal.stockAvailable) || 0);
      factoryStockByItemId.set(key, existing);
    }

    for (const review of reviewRows || []) {
      const key = String(review.productId);
      const entry = reviewAggregates.get(key) || { sum: 0, count: 0 };
      entry.sum += Math.min(5, Math.max(1, Math.round(Number(review.rating) || 0)));
      entry.count += 1;
      reviewAggregates.set(key, entry);
    }

    const reservedByOrderItem = new Map<string, number>();
    for (const resRow of reservationRes.data || []) {
      const pid = String(resRow.productId);
      const qty = Math.max(0, Math.floor(Number(resRow.quantity) || 0));
      customCommittedByProduct.set(pid, (customCommittedByProduct.get(pid) ?? 0) + qty);
      if (resRow.orderItemId) {
        const oid = String(resRow.orderItemId);
        reservedByOrderItem.set(oid, (reservedByOrderItem.get(oid) ?? 0) + qty);
      }
    }

    const OPEN_FULFILLMENT = new Set(['PENDING', 'CONFIRMED', 'PACKED']);
    const validOrderIds: string[] = [];
    const openOrderIdSet = new Set<string>();
    for (const o of (validOrders || []) as Array<{ id?: string; fulfillmentStatus?: string }>) {
      if (!o.id) continue;
      const oid = String(o.id);
      validOrderIds.push(oid);
      if (o.fulfillmentStatus && OPEN_FULFILLMENT.has(String(o.fulfillmentStatus).toUpperCase())) {
        openOrderIdSet.add(oid);
      }
    }

    // Fetch order items ONCE and compute both sold totals and unreserved open commitments.
    if (validOrderIds.length > 0) {
      try {
        const { data: orderItems } = await adminSupabase
          .from('ecommerce_order_items')
          .select('id, orderId, productId, quantity')
          .in('orderId', validOrderIds);
        for (const item of orderItems || []) {
          if (!item.productId) continue;
          const pid = String(item.productId);
          const qty = Math.max(0, Math.floor(Number(item.quantity) || 0));
          if (qty <= 0) continue;

          soldCountByProduct.set(pid, (soldCountByProduct.get(pid) ?? 0) + qty);

          if (customProductIdSet.has(pid) && item.orderId && openOrderIdSet.has(String(item.orderId))) {
            const alreadyReserved = reservedByOrderItem.get(String(item.id)) ?? 0;
            const unreservedOpen = Math.max(0, qty - alreadyReserved);
            if (unreservedOpen > 0) {
              customCommittedByProduct.set(pid, (customCommittedByProduct.get(pid) ?? 0) + unreservedOpen);
            }
          }
        }
      } catch (salesErr) {
        console.warn('Could not load product sales/commitment totals:', salesErr);
      }
    }
  }

  const mappedEntries = rows
    .map((row) => {
      const product = mapProductRow(
        row,
        options?.isWholesale,
        options?.wholesaleTier,
        reviewAggregates.get(row.id),
        customCommittedByProduct.get(row.id) ?? 0,
        soldCountByProduct.get(row.id) ?? 0,
        row.itemMasterId ? factoryStockByItemId.get(row.itemMasterId) ?? null : null,
      );
      if (!product) return null;
      const fitObj = row.fitment && typeof row.fitment === 'object' && !Array.isArray(row.fitment)
        ? (row.fitment as Record<string, unknown>)
        : {};
      const parentage = fitObj.parentage === 'parent' || fitObj.parentage === 'child' ? fitObj.parentage : undefined;
      const parentSku = typeof fitObj.parentSku === 'string' ? fitObj.parentSku.trim().toUpperCase() : '';
      const sku = typeof row.sku === 'string' ? row.sku.trim().toUpperCase() : '';
      return { product, parentage, parentSku, sku };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  // Group colour variants by shared family key (parentSku), with or without a separate Parent shell row
  const parentEntryBySku = new Map<string, (typeof mappedEntries)[number]>();
  for (const e of mappedEntries) {
    if (e.parentage === 'parent' && e.sku) {
      parentEntryBySku.set(e.sku, e);
    }
  }

  const childrenByFamilyKey = new Map<string, typeof mappedEntries>();
  for (const entry of mappedEntries) {
    if (entry.parentage === 'child' && entry.parentSku) {
      const list = childrenByFamilyKey.get(entry.parentSku) ?? [];
      list.push(entry);
      childrenByFamilyKey.set(entry.parentSku, list);
    }
  }

  const buildColorsFromSiblings = (siblings: typeof mappedEntries): ProductColor[] =>
    siblings.map((childEntry) => {
      const c = childEntry.product;
      const colMeta = c.colors?.[0];
      const colName = colMeta?.name || c.n.split(' - ').pop() || 'Variant';
      const colHex = colMeta?.hex || '#1b1b1e';
      const colImages = colMeta?.images && colMeta.images.length > 0 ? colMeta.images : c.images;
      return {
        name: colName,
        hex: colHex,
        filter: colMeta?.filter,
        images: colImages,
        variantId: c.id,
        variantSku: childEntry.sku,
        price: c.p,
        originalPrice: c.o,
        wholesalePrice: c.wholesalePrice,
        stockCount: c.stockCount ?? null,
        inStock: c.inStock ?? true,
      };
    });

  const handledFamilyKeys = new Set<string>();
  const products: Product[] = [];

  for (const entry of mappedEntries) {
    // 1. Legacy Parent shell row (if present in DB)
    if (entry.parentage === 'parent' && entry.sku) {
      const siblings = childrenByFamilyKey.get(entry.sku) ?? [];
      if (siblings.length > 0) {
        const mergedColors = buildColorsFromSiblings(siblings);
        entry.product.colors = mergedColors;
        entry.product.inStock = mergedColors.some((mc) => mc.inStock !== false);
        if (mergedColors.every((mc) => typeof mc.stockCount === 'number')) {
          entry.product.stockCount = mergedColors.reduce((sum, mc) => sum + (mc.stockCount ?? 0), 0);
        }
      }
      handledFamilyKeys.add(entry.sku);
      products.push(entry.product);
      continue;
    }

    // 2. Family-key grouped siblings (no Parent shell row needed)
    if (entry.parentage === 'child' && entry.parentSku) {
      if (parentEntryBySku.has(entry.parentSku) || handledFamilyKeys.has(entry.parentSku)) {
        continue; // Already represented by its Parent or lead sibling card
      }
      handledFamilyKeys.add(entry.parentSku);
      const siblings = childrenByFamilyKey.get(entry.parentSku) ?? [entry];
      const lead = siblings.find((s) => s.product.inStock !== false) ?? siblings[0];
      const mergedColors = buildColorsFromSiblings(siblings);
      const leadColName = lead.product.colors?.[0]?.name?.trim();
      let cleanTitle = lead.product.n;
      if (leadColName) {
        const escaped = leadColName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        cleanTitle = cleanTitle
          .replace(new RegExp(`(?:\\s+-\\s+${escaped}|\\s*\\(${escaped}\\)|\\s+${escaped})$`, 'i'), '')
          .trim() || lead.product.n;
      }

      const cardProduct: Product = {
        ...lead.product,
        n: cleanTitle,
        colors: mergedColors,
        inStock: mergedColors.some((mc) => mc.inStock !== false),
        ...(mergedColors.every((mc) => typeof mc.stockCount === 'number')
          ? { stockCount: mergedColors.reduce((sum, mc) => sum + (mc.stockCount ?? 0), 0) }
          : {}),
      };
      products.push(cardProduct);
      continue;
    }

    // 3. Standalone 1-SKU product
    products.push(entry.product);
  }

  // Build live 2-level storefront category hierarchy (Master Groups -> Subcategories)
  const rawCats = (categoryRows || []) as Array<{
    id: string;
    slug: string;
    name: string;
    description: string | null;
    artKey: string | null;
    parentId: string | null;
    sortOrder: number | null;
    status: string;
  }>;

  const catIdSet = new Set(rawCats.map((c) => c.id));
  const directCountById = new Map<string, number>();

  for (const product of products) {
    if (product.categoryId && catIdSet.has(product.categoryId)) {
      directCountById.set(product.categoryId, (directCountById.get(product.categoryId) ?? 0) + 1);
      continue;
    }
    const pSlug = slugifyCategory(product.c || '');
    const pLabelSlug = slugifyCategory(product.categoryLabel || '');
    const matched = rawCats.find((c) => {
      const cSlug = slugifyCategory(c.slug || c.name);
      const cNameSlug = slugifyCategory(c.name);
      return (
        (pSlug && (cSlug === pSlug || cNameSlug === pSlug)) ||
        (pLabelSlug && (cSlug === pLabelSlug || cNameSlug === pLabelSlug))
      );
    });
    if (matched) {
      directCountById.set(matched.id, (directCountById.get(matched.id) ?? 0) + 1);
      product.categoryId = matched.id;
    }
  }

  // Inherit category thumbnail if product does not have its own image
  const rawCatById = new Map(rawCats.map((c) => [c.id, c]));
  for (const product of products) {
    if (!product.image) {
      const cat = product.categoryId ? rawCatById.get(product.categoryId) : undefined;
      const parentCat = cat?.parentId ? rawCatById.get(cat.parentId) : undefined;
      const catImg = isImageUrl(cat?.artKey) || isImageUrl(parentCat?.artKey);
      if (catImg) {
        product.image = catImg;
        if (!product.images || product.images.length === 0) {
          product.images = [catImg];
        }
      }
    }
  }

  const nodeMap = new Map<string, StorefrontCategory>();
  for (const c of rawCats) {
    const directCount = directCountById.get(c.id) ?? 0;
    nodeMap.set(c.id, {
      id: c.id,
      slug: c.slug,
      name: c.name,
      description: c.description,
      artKey: c.artKey,
      parentId: c.parentId && catIdSet.has(c.parentId) ? c.parentId : null,
      sortOrder: c.sortOrder ?? 0,
      productCount: directCount,
      totalProductCount: directCount,
      children: [],
    });
  }

  const rootCategories: StorefrontCategory[] = [];
  for (const node of nodeMap.values()) {
    if (node.parentId && nodeMap.has(node.parentId)) {
      nodeMap.get(node.parentId)!.children.push(node);
    } else {
      rootCategories.push(node);
    }
  }

  for (const root of rootCategories) {
    root.children.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    root.totalProductCount =
      root.productCount + root.children.reduce((sum, child) => sum + child.productCount, 0);
  }
  rootCategories.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));

  // Resolve up to 3 Main Navbar Master Groups from store.settings.mainNavCategoryIds
  // (defaults automatically to the first 3 published Master Groups when not customized).
  const storeSettingsObj =
    (store as any).settings && typeof (store as any).settings === 'object' && !Array.isArray((store as any).settings)
      ? ((store as any).settings as Record<string, unknown>)
      : {};
  const rootIdSet = new Set(rootCategories.map((r) => r.id));
  const rawMainIds = storeSettingsObj.mainNavCategoryIds;
  let mainNavCategoryIds: string[];
  if (Array.isArray(rawMainIds)) {
    const valid: string[] = [];
    for (const raw of rawMainIds) {
      if (typeof raw !== 'string') continue;
      const id = raw.trim();
      if (!id || !rootIdSet.has(id) || valid.includes(id)) continue;
      valid.push(id);
      if (valid.length >= MAX_MAIN_NAV_GROUPS) break;
    }
    mainNavCategoryIds =
      rawMainIds.length === 0 || valid.length > 0
        ? valid
        : rootCategories.slice(0, MAX_MAIN_NAV_GROUPS).map((r) => r.id);
  } else {
    mainNavCategoryIds = rootCategories.slice(0, MAX_MAIN_NAV_GROUPS).map((r) => r.id);
  }

  const mainNavSet = new Set(mainNavCategoryIds);
  for (const root of rootCategories) {
    root.isMainNav = mainNavSet.has(root.id);
  }

  const flatCategories = Array.from(nodeMap.values());

  return {
    store: { slug: store.slug, settings: storeSettingsObj },
    products,
    categories: rootCategories,
    flatCategories,
    mainNavCategoryIds,
  };
}

export interface StorefrontProductSeo {
  id: number;
  name: string;
  description: string;
  price: number;
  categoryKey: string;
  categoryLabel?: string;
  images: string[];
  rating: number;
  reviewCount: number;
}

const getCachedPublicStoreId = unstable_cache(
  async (storeSlug: string): Promise<string | null> => {
    const supabase = getSupabaseAdmin();
    const { data } = await supabase
      .from('ecommerce_stores')
      .select('id')
      .eq('slug', storeSlug)
      .eq('isPublic', true)
      .eq('status', 'PUBLISHED')
      .maybeSingle();
    return data?.id ? String(data.id) : null;
  },
  ['storefront-public-store-id'],
  { revalidate: 300 },
);

/**
 * Lightweight single-product SEO lookup for /product/[id]/layout.tsx.
 * Avoids loading the entire catalog, orders, reservations, and categories on every product click.
 */
export async function getStorefrontProductSeoById(publicId: number): Promise<StorefrontProductSeo | null> {
  if (!Number.isFinite(publicId)) return null;
  const { storeSlug } = getCatalogConfig();

  const fetchSingle = unstable_cache(
    async (slug: string, pid: number): Promise<StorefrontProductSeo | null> => {
      const storeId = await getCachedPublicStoreId(slug);
      if (!storeId) return null;

      const supabase = getSupabaseAdmin();
      const { data: row, error } = await supabase
        .from('ecommerce_products')
        .select('publicId, name, description, price, rating, reviewCount, categoryKey, categoryLabel, images, colors')
        .eq('storeId', storeId)
        .eq('publicId', pid)
        .eq('status', 'PUBLISHED')
        .not('publishedAt', 'is', null)
        .maybeSingle();

      if (error || !row) return null;

      const name = asNonEmptyString(row.name);
      const price = asFiniteNumber(row.price);
      if (!name || price === null) return null;

      const images: string[] = [];
      if (Array.isArray(row.images)) {
        for (const img of row.images) {
          const valid = isImageUrl(img);
          if (valid && !images.includes(valid)) images.push(valid);
        }
      }
      if (images.length === 0 && Array.isArray(row.colors)) {
        for (const c of row.colors as Array<Record<string, unknown>>) {
          if (Array.isArray(c?.images)) {
            for (const img of c.images) {
              const valid = isImageUrl(img);
              if (valid && !images.includes(valid)) images.push(valid);
            }
          }
        }
      }

      const categoryKey = asCategory(row.categoryKey);
      const categoryLabel = asNonEmptyString(row.categoryLabel) ?? resolveCategoryLabel(categoryKey);

      return {
        id: Number(row.publicId),
        name,
        description: asNonEmptyString(row.description) ?? '',
        price,
        categoryKey,
        categoryLabel,
        images,
        rating: asFiniteNumber(row.rating) ?? 0,
        reviewCount: asFiniteNumber(row.reviewCount) ?? 0,
      };
    },
    ['storefront-product-seo', storeSlug, String(publicId)],
    { revalidate: 300 },
  );

  try {
    return await fetchSingle(storeSlug, publicId);
  } catch {
    return null;
  }
}
