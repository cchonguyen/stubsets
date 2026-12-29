import { currentBudget } from '../lineup/budget';
import type { AllowedImageMime } from '../lineup/http';
import {
  parseImageDimensions,
  sha256Hex,
  type PortraitImagesBinding,
} from '../portraits/resize';

export const LOGO_MAX_INPUT_BYTES = 5 * 1024 * 1024; // 5 MiB
export const LOGO_BOX_512 = { width: 512, height: 256 } as const;
export const LOGO_BOX_1024 = { width: 1024, height: 512 } as const;
export const LOGO_WEBP_QUALITY = 84;

export class LogoUploadError extends Error {
  constructor(
    public readonly code: 'invalid_mime' | 'svg_rejected' | 'too_large' | 'invalid_image' | 'transform_failed',
    message: string,
    public readonly status: 400 | 413 | 415 | 502 = 400,
  ) {
    super(message);
    this.name = 'LogoUploadError';
  }
}

export interface PreparedLogoVariants {
  key512: string;
  key1024: string;
  bytes512: Uint8Array;
  bytes1024: Uint8Array;
  contentType: AllowedImageMime;
  width: number;
  height: number;
}

export function scaleDownDimensions(
  srcWidth: number,
  srcHeight: number,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } {
  if (srcWidth <= 0 || srcHeight <= 0) return { width: maxWidth, height: maxHeight };
  const scale = Math.min(1, maxWidth / srcWidth, maxHeight / srcHeight);
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

function extForMime(mime: AllowedImageMime): 'webp' | 'png' | 'jpg' {
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/png') return 'png';
  return 'jpg';
}

function sniffRasterMime(bytes: Uint8Array): AllowedImageMime | null {
  if (bytes.byteLength < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

function detectImageHeader(bytes: Uint8Array): { mime: AllowedImageMime; width: number; height: number } | null {
  const mime = sniffRasterMime(bytes);
  if (!mime) return null;
  try {
    const dims = parseImageDimensions(bytes, mime);
    if (dims.width > 0 && dims.height > 0) return { mime, width: dims.width, height: dims.height };
  } catch {
    return null;
  }
  return null;
}

function looksLikeSvg(bytes: Uint8Array, declaredMime?: string): boolean {
  if (declaredMime && /svg/i.test(declaredMime)) return true;
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(256, bytes.byteLength))).trimStart();
  return head.startsWith('<svg') || head.startsWith('<?xml');
}

function bytesToStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function transformScaleDown(
  images: PortraitImagesBinding,
  bytes: Uint8Array,
  box: { width: number; height: number },
): Promise<Uint8Array> {
  currentBudget()?.take();
  const result = await images
    .input(bytesToStream(bytes))
    .transform({ width: box.width, height: box.height, fit: 'scale-down' })
    .output({ format: 'image/webp', quality: LOGO_WEBP_QUALITY });
  const resp = result.response();
  if (resp.ok === false) {
    throw new LogoUploadError('transform_failed', `Logo resize failed (${resp.status ?? 'error'}).`, 502);
  }
  return new Uint8Array(await resp.arrayBuffer());
}

/**
 * Validates and prepares two bounding-box scale-down logo variants (512x256 and 1024x512).
 * Rejects SVG (client must rasterize via <canvas> first) and non-raster payloads.
 */
export async function prepareLogoUpload(
  input: { bytes: Uint8Array; mime?: string },
  opts: { images?: PortraitImagesBinding | null; maxInputBytes?: number } = {},
): Promise<PreparedLogoVariants> {
  const maxBytes = opts.maxInputBytes ?? LOGO_MAX_INPUT_BYTES;
  if (!input.bytes || input.bytes.byteLength === 0) {
    throw new LogoUploadError('invalid_image', 'Upload an image file.', 400);
  }
  if (input.bytes.byteLength > maxBytes) {
    throw new LogoUploadError('too_large', 'Logo file is too large (max 5 MB).', 413);
  }
  if (looksLikeSvg(input.bytes, input.mime)) {
    throw new LogoUploadError(
      'svg_rejected',
      'SVG uploads must be rasterized to PNG or WebP in the browser before upload.',
      415,
    );
  }

  const detected = detectImageHeader(input.bytes);
  if (!detected) {
    throw new LogoUploadError('invalid_mime', 'Upload a valid PNG, WebP, or JPEG image.', 415);
  }

  const hash = (await sha256Hex(input.bytes)).slice(0, 16);

  if (opts.images) {
    const [bytes512, bytes1024] = await Promise.all([
      transformScaleDown(opts.images, input.bytes, LOGO_BOX_512),
      transformScaleDown(opts.images, input.bytes, LOGO_BOX_1024),
    ]);
    const dims1024 = detectImageHeader(bytes1024) ?? scaleDownDimensions(detected.width, detected.height, LOGO_BOX_1024.width, LOGO_BOX_1024.height);
    return {
      key512: `logos/${hash}-512.webp`,
      key1024: `logos/${hash}-1024.webp`,
      bytes512,
      bytes1024,
      contentType: 'image/webp',
      width: dims1024.width,
      height: dims1024.height,
    };
  }

  // Local Node fallback when env.IMAGES is absent: preserve original raster format and actual dimensions.
  const ext = extForMime(detected.mime);
  const dims = scaleDownDimensions(detected.width, detected.height, LOGO_BOX_1024.width, LOGO_BOX_1024.height);
  return {
    key512: `logos/${hash}-512.${ext}`,
    key1024: `logos/${hash}-1024.${ext}`,
    bytes512: input.bytes,
    bytes1024: input.bytes,
    contentType: detected.mime,
    width: dims.width,
    height: dims.height,
  };
}
