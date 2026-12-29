import type { LogoTreatment } from '../server/lineup/types';

export const MAX_LOGO_UPLOAD_BYTES = 5 * 1024 * 1024;
export const SVG_RASTER_MAX_WIDTH = 1024;
export const SVG_RASTER_MAX_HEIGHT = 512;

export interface LogoUrls {
  url512: string;
  url1024: string;
}

/**
 * Derive public /logos/* URLs for both 512px and 1024px variants from a stored logo key
 * (e.g. `logos/<hash>-512.webp` -> `/logos/<hash>-512.webp` and `/logos/<hash>-1024.webp`).
 */
export function logoUrlsForKey(key: string | null | undefined): LogoUrls | null {
  if (!key || typeof key !== 'string') return null;
  const trimmed = key.trim().replace(/^\/+/, '');
  const stripped = trimmed.startsWith('logos/') ? trimmed.slice('logos/'.length) : trimmed;
  if (!stripped || stripped.includes('..') || stripped.includes('/')) return null;
  const m = /^([a-z0-9_-]+)-(512|1024)\.(webp|png|jpe?g)$/i.exec(stripped);
  if (!m) {
    const single = `/logos/${stripped}`;
    return { url512: single, url1024: single };
  }
  const [, stem, , ext] = m;
  return {
    url512: `/logos/${stem}-512.${ext}`,
    url1024: `/logos/${stem}-1024.${ext}`,
  };
}

export function isSvgFile(file: { type?: string; name?: string }): boolean {
  const mime = (file.type ?? '').trim().toLowerCase();
  if (mime === 'image/svg+xml' || mime === 'image/svg') return true;
  const name = (file.name ?? '').trim().toLowerCase();
  return name.endsWith('.svg');
}

export function validateLogoFile(file: { type?: string; name?: string; size?: number }): string | null {
  if (typeof file.size === 'number' && file.size > MAX_LOGO_UPLOAD_BYTES) {
    return 'Logo file must be 5 MB or smaller.';
  }
  if (typeof file.size === 'number' && file.size === 0) {
    return 'Logo file is empty.';
  }
  if (isSvgFile(file)) return null;
  const mime = (file.type ?? '').trim().toLowerCase();
  const name = (file.name ?? '').trim().toLowerCase();
  const allowedMimes = new Set(['image/png', 'image/webp', 'image/jpeg', 'image/jpg']);
  if (mime && allowedMimes.has(mime)) return null;
  if (/\.(png|webp|jpe?g)$/i.test(name)) return null;
  return 'Upload a PNG, WebP, JPEG, or SVG file.';
}

/**
 * Compute target raster dimensions fitting inside `maxW x maxH` while preserving aspect ratio.
 * Used when rasterizing SVG uploads on a client-side `<canvas>` at high DPI.
 */
export function computeRasterDimensions(
  naturalWidth: number,
  naturalHeight: number,
  maxW: number = SVG_RASTER_MAX_WIDTH,
  maxH: number = SVG_RASTER_MAX_HEIGHT,
): { width: number; height: number } {
  if (!Number.isFinite(naturalWidth) || !Number.isFinite(naturalHeight) || naturalWidth <= 0 || naturalHeight <= 0) {
    return { width: maxW, height: maxH };
  }
  const scale = Math.min(maxW / naturalWidth, maxH / naturalHeight);
  return {
    width: Math.max(1, Math.round(naturalWidth * scale)),
    height: Math.max(1, Math.round(naturalHeight * scale)),
  };
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read the selected file.'));
    };
    reader.readAsDataURL(blob);
  });
}

/**
 * Rasterize an SVG file on a client-side `<canvas>` into a transparent PNG data URL
 * so the server never accepts or serves raw SVG markup.
 */
export async function rasterizeSvgToPngDataUrl(file: File): Promise<string> {
  const svgText = await file.text();
  const svgBlob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
  const objectUrl = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not render SVG for rasterization.'));
      el.src = objectUrl;
    });
    const { width, height } = computeRasterDimensions(
      img.naturalWidth || img.width || SVG_RASTER_MAX_WIDTH,
      img.naturalHeight || img.height || SVG_RASTER_MAX_HEIGHT,
    );
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context is unavailable.');
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Validate and prepare a user-selected logo file for upload.
 * SVGs are rasterized client-side to PNG; raster files (PNG/WebP/JPEG) pass through directly.
 */
export async function prepareLogoFileForUpload(file: File): Promise<{ dataUrl: string; rasterizedFromSvg: boolean }> {
  const err = validateLogoFile(file);
  if (err) throw new Error(err);
  if (isSvgFile(file)) {
    const dataUrl = await rasterizeSvgToPngDataUrl(file);
    return { dataUrl, rasterizedFromSvg: true };
  }
  const dataUrl = await readAsDataUrl(file);
  return { dataUrl, rasterizedFromSvg: false };
}

export function hasEffectiveLogo(item: { logoKey?: string | null; brandLogoKey?: string | null }): boolean {
  return Boolean(item.logoKey || item.brandLogoKey);
}

export const LOGO_TREATMENT_OPTIONS: Array<{ value: LogoTreatment; label: string; hint: string }> = [
  { value: 'full_color', label: 'Full color', hint: 'Keep original colors untouched' },
  { value: 'mono_dark', label: 'Monochrome (dark)', hint: 'Tint dark mark to match ticket ink' },
  { value: 'mono_light', label: 'Monochrome (light)', hint: 'Tint light mark to match ticket ink' },
];
