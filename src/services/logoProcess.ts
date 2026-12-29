// Client-side RGBA pixel helpers for preparing non-transparent festival logos before upload.
// Pure pixel functions run in Node tests without a DOM; processLogoDataUrl wraps them in <canvas>.
import type { LogoTreatment } from '../server/lineup/types';
import { computeRasterDimensions, SVG_RASTER_MAX_HEIGHT, SVG_RASTER_MAX_WIDTH } from './logoUpload';

export type LogoProcessMode = 'original' | 'remove_bg' | 'extract_light' | 'extract_dark';

export interface LogoProcessOptions {
  mode: LogoProcessMode;
  /** 0..100 slider controlling color-distance tolerance (remove_bg) or luminance cutoff (extract_*). */
  strength: number;
  /** Crop empty transparent margins after processing so marks fill ticket slots cleanly. */
  autoTrim: boolean;
}

export interface TrimBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

function rgbDist(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/** Sample the 4 corners of an RGBA image to estimate the solid backdrop color. */
export function sampleCornerColor(data: Uint8ClampedArray, width: number, height: number): [number, number, number] {
  const coords = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ];
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (const [cx, cy] of coords) {
    const idx = (cy * width + cx) * 4;
    if (data[idx + 3] > 16) {
      r += data[idx];
      g += data[idx + 1];
      b += data[idx + 2];
      n++;
    }
  }
  if (n === 0) return [255, 255, 255];
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

/**
 * Edge-connected flood-fill background removal with soft 1-step edge feathering.
 * Keeps interior colors intact even if they resemble the backdrop color.
 */
export function removeSolidBackgroundRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  opts: { tolerance: number; seedColor?: [number, number, number] },
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data);
  if (width <= 0 || height <= 0) return out;

  const [sr, sg, sb] = opts.seedColor ?? sampleCornerColor(data, width, height);
  // Map 0..100 slider to Euclidean RGB distance 0..170 (max RGB distance is ~441).
  const maxDist = Math.max(4, Math.min(220, (opts.tolerance / 100) * 170));
  const featherDist = maxDist * 1.35;

  const total = width * height;
  const visited = new Uint8Array(total);
  const removed = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const trySeed = (x: number, y: number) => {
    const pos = y * width + x;
    if (visited[pos]) return;
    const idx = pos * 4;
    const a = data[idx + 3];
    if (a <= 8 || rgbDist(data[idx], data[idx + 1], data[idx + 2], sr, sg, sb) <= maxDist) {
      visited[pos] = 1;
      removed[pos] = 1;
      queue[tail++] = pos;
    }
  };

  for (let x = 0; x < width; x++) {
    trySeed(x, 0);
    trySeed(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    trySeed(0, y);
    trySeed(width - 1, y);
  }

  while (head < tail) {
    const pos = queue[head++];
    const x = pos % width;
    const y = (pos - x) / width;
    if (x > 0) trySeed(x - 1, y);
    if (x + 1 < width) trySeed(x + 1, y);
    if (y > 0) trySeed(x, y - 1);
    if (y + 1 < height) trySeed(x, y + 1);
  }

  // Clear removed pixels and feather 1px boundary pixels within featherDist.
  for (let pos = 0; pos < total; pos++) {
    const idx = pos * 4;
    if (removed[pos]) {
      out[idx + 3] = 0;
      continue;
    }
    const x = pos % width;
    const y = (pos - x) / width;
    const touchesRemoved =
      (x > 0 && removed[pos - 1]) ||
      (x + 1 < width && removed[pos + 1]) ||
      (y > 0 && removed[pos - width]) ||
      (y + 1 < height && removed[pos + width]);
    if (touchesRemoved) {
      const d = rgbDist(data[idx], data[idx + 1], data[idx + 2], sr, sg, sb);
      if (d < featherDist) {
        const ratio = Math.max(0, Math.min(1, (d - maxDist) / Math.max(1, featherDist - maxDist)));
        out[idx + 3] = Math.round(data[idx + 3] * ratio);
      }
    }
  }

  return out;
}

/**
 * Luminance-to-alpha extraction for monochrome marks on dark or light backgrounds.
 * Produces smooth anti-aliased transparent PNGs that pair natively with CSS mask-image tinting.
 */
export function extractMonoMarkRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  opts: { mode: 'light_on_dark' | 'dark_on_light'; strength: number },
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data.length);
  if (width <= 0 || height <= 0) return out;

  // Map 0..100 strength to low cutoff 0.05..0.65 (higher strength removes more background haze).
  const low = 0.05 + (Math.max(0, Math.min(100, opts.strength)) / 100) * 0.6;
  const high = Math.min(0.98, low + 0.28);
  const span = Math.max(0.05, high - low);
  const ink = opts.mode === 'light_on_dark' ? 255 : 0;

  for (let i = 0; i < data.length; i += 4) {
    const srcAlpha = data[i + 3] / 255;
    if (srcAlpha <= 0) {
      out[i + 3] = 0;
      continue;
    }
    const luma = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
    const signal = opts.mode === 'light_on_dark' ? luma : 1 - luma;
    const norm = Math.max(0, Math.min(1, (signal - low) / span));
    out[i] = ink;
    out[i + 1] = ink;
    out[i + 2] = ink;
    out[i + 3] = Math.round(norm * srcAlpha * 255);
  }

  return out;
}

/** Find tight bounding box of non-transparent pixels (with optional padding). */
export function trimTransparentRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  alphaThreshold = 8,
  pad = 2,
): TrimBox {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = data[(y * width + x) * 4 + 3];
      if (a > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return { x: 0, y: 0, width, height };
  }
  const x = Math.max(0, minX - pad);
  const y = Math.max(0, minY - pad);
  const right = Math.min(width - 1, maxX + pad);
  const bottom = Math.min(height - 1, maxY + pad);
  return { x, y, width: right - x + 1, height: bottom - y + 1 };
}

/** Browser-side wrapper applying LogoProcessOptions onto a data URL via <canvas>. */
export async function processLogoDataUrl(sourceDataUrl: string, opts: LogoProcessOptions): Promise<string> {
  if (opts.mode === 'original' && !opts.autoTrim) return sourceDataUrl;
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not decode logo image for processing.'));
    el.src = sourceDataUrl;
  });
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  if (!natW || !natH) return sourceDataUrl;
  // Cap working canvas to the server's max 1024x512 variant so large pasted images stay fast and compact.
  const needsDownscale = natW > SVG_RASTER_MAX_WIDTH || natH > SVG_RASTER_MAX_HEIGHT;
  const { width, height } = needsDownscale
    ? computeRasterDimensions(natW, natH, SVG_RASTER_MAX_WIDTH, SVG_RASTER_MAX_HEIGHT)
    : { width: natW, height: natH };

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return sourceDataUrl;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  const imgData = ctx.getImageData(0, 0, width, height);
  let pixels: Uint8ClampedArray = imgData.data;
  if (opts.mode === 'remove_bg') {
    pixels = removeSolidBackgroundRgba(pixels, width, height, { tolerance: opts.strength });
  } else if (opts.mode === 'extract_light') {
    pixels = extractMonoMarkRgba(pixels, width, height, { mode: 'light_on_dark', strength: opts.strength });
  } else if (opts.mode === 'extract_dark') {
    pixels = extractMonoMarkRgba(pixels, width, height, { mode: 'dark_on_light', strength: opts.strength });
  }

  const nextImageData = new ImageData(new Uint8ClampedArray(pixels), width, height);
  ctx.putImageData(nextImageData, 0, 0);

  if (opts.autoTrim) {
    const box = trimTransparentRgba(pixels, width, height);
    if (box.width > 0 && box.height > 0 && (box.width < width || box.height < height)) {
      const trimmed = document.createElement('canvas');
      trimmed.width = box.width;
      trimmed.height = box.height;
      const tctx = trimmed.getContext('2d');
      if (tctx) {
        tctx.drawImage(canvas, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);
        return trimmed.toDataURL('image/png');
      }
    }
  }

  return canvas.toDataURL('image/png');
}

/**
 * Inspect opaque pixels of a transparent logo to auto-detect whether it is a monochrome
 * white (`mono_light`), monochrome black (`mono_dark`), or colorful (`full_color`) mark.
 * Only classifies as monochrome when the image already has transparency (so opaque boxes stay `full_color`).
 */
export function detectLogoTreatmentRgba(data: Uint8ClampedArray, width: number, height: number): LogoTreatment {
  const total = width * height;
  if (total <= 0) return 'full_color';
  let opaqueCount = 0;
  let transparentCount = 0;
  let lowSatCount = 0;
  let lumaSum = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 16) {
      transparentCount++;
      continue;
    }
    if (a < 64) continue;
    opaqueCount++;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (chroma < 28) lowSatCount++;
    lumaSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  // Require meaningful transparency so solid-backdrop JPEGs/PNGs stay full_color until cleaned up.
  if (opaqueCount === 0 || transparentCount / total < 0.08) return 'full_color';
  if (lowSatCount / opaqueCount < 0.9) return 'full_color';
  const avgLuma = lumaSum / opaqueCount;
  if (avgLuma >= 145) return 'mono_light';
  if (avgLuma <= 110) return 'mono_dark';
  return 'full_color';
}

export async function detectLogoTreatmentFromDataUrl(dataUrl: string): Promise<LogoTreatment> {
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('decode failed'));
      el.src = dataUrl;
    });
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (!natW || !natH) return 'full_color';
    const { width, height } = computeRasterDimensions(natW, natH, 256, 256);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return 'full_color';
    ctx.drawImage(img, 0, 0, width, height);
    const imgData = ctx.getImageData(0, 0, width, height);
    return detectLogoTreatmentRgba(imgData.data, width, height);
  } catch {
    return 'full_color';
  }
}
