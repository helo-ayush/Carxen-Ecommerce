export function slugifyProductName(name?: string | null): string {
  if (!name) return '';
  return String(name)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
}

/**
 * Builds an SEO-friendly hybrid slug+ID segment:
 *   "carxen-seat-cover-nappa-tata-harrier-10"
 * Falls back to the raw numeric ID if name is unavailable.
 */
export function buildProductSlugSegment(id: number | string, name?: string | null): string {
  const numId = typeof id === 'number' ? id : parseProductIdParam(String(id));
  const idPart = Number.isFinite(numId) && numId > 0 ? String(numId) : String(id).trim();
  const slug = slugifyProductName(name);
  return slug ? `${slug}-${idPart}` : idPart;
}

export function getProductPath(
  productOrId: { id: number | string; n?: string | null; name?: string | null } | number | string,
  nameOverride?: string | null,
): string {
  if (typeof productOrId === 'object' && productOrId !== null) {
    return `/product/${buildProductSlugSegment(productOrId.id, nameOverride ?? productOrId.n ?? productOrId.name)}`;
  }
  return `/product/${buildProductSlugSegment(productOrId, nameOverride)}`;
}

export function getWholesaleProductPath(
  productOrId: { id: number | string; n?: string | null; name?: string | null } | number | string,
  nameOverride?: string | null,
): string {
  if (typeof productOrId === 'object' && productOrId !== null) {
    return `/wholesale/product/${buildProductSlugSegment(productOrId.id, nameOverride ?? productOrId.n ?? productOrId.name)}`;
  }
  return `/wholesale/product/${buildProductSlugSegment(productOrId, nameOverride)}`;
}

/**
 * Extracts the numeric product ID from either:
 *   - "10"                                       -> 10
 *   - "carxen-seat-cover-nappa-tata-harrier-10"  -> 10
 * Returns NaN if no trailing numeric ID is found.
 */
export function parseProductIdParam(raw: string | string[] | undefined | null): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return NaN;
  const trimmed = decodeURIComponent(String(value)).trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const match = trimmed.match(/-(\d+)$/);
  return match ? Number(match[1]) : NaN;
}
