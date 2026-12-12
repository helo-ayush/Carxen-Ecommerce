/**
 * Normalize externally hosted image URLs (Dropbox, Google Drive) into direct
 * renderable image links so pasted share links (`?dl=0`, `?dl=1`, etc.) work
 * cleanly in <img> tags and Next.js Image across the storefront.
 */
export function normalizeHostedImageUrl(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') || trimmed.startsWith('data:image/') || trimmed.startsWith('blob:')) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();

    // Dropbox share links: www.dropbox.com/scl/fi/...?...&dl=0 -> ...&raw=1 (preserves rlkey!)
    if (host === 'dropbox.com' || host === 'www.dropbox.com' || host === 'dl.dropbox.com') {
      parsed.searchParams.delete('dl');
      parsed.searchParams.set('raw', '1');
      return parsed.toString();
    }

    // Google Drive share links: drive.google.com/file/d/<id>/view -> uc?export=view&id=<id>
    if (host === 'drive.google.com') {
      const fileMatch = parsed.pathname.match(/^\/file\/d\/([^/]+)/);
      const idParam = parsed.searchParams.get('id');
      const fileId = fileMatch?.[1] || idParam;
      if (fileId && !parsed.pathname.startsWith('/uc')) {
        return `https://drive.google.com/uc?export=view&id=${encodeURIComponent(fileId)}`;
      }
    }
  } catch {
    // Non-URL string; return trimmed as-is
  }

  return trimmed;
}
