import { currentBudget } from '../lineup/budget';
import {
  DEFAULT_BINARY_MAX_BYTES,
  type AllowedImageMime,
} from '../lineup/http';

export type ImageMime = AllowedImageMime;

export interface ImageDimensions {
  width: number;
  height: number;
}

export type PortraitResizeErrorCode =
  | 'invalid_mime'
  | 'download_too_large'
  | 'invalid_image_header'
  | 'image_too_small'
  | 'transform_failed';

export class PortraitResizeError extends Error {
  constructor(
    public readonly code: PortraitResizeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PortraitResizeError';
  }
}

export const PORTRAIT_MIN_DIMENSION = 64;
export const PORTRAIT_FAST_PATH_MIN_DIMENSION = 96;
export const PORTRAIT_FAST_PATH_MAX_DIMENSION = 640;
export const PORTRAIT_FAST_PATH_MAX_RATIO = 1.05;
export const PORTRAIT_FAST_PATH_MAX_BYTES = 153_600; // 150 KB
export const PORTRAIT_MAX_INPUT_BYTES = DEFAULT_BINARY_MAX_BYTES; // 10 MiB

export const PORTRAIT_PRIMARY_SIZE = 256;
export const PORTRAIT_PRIMARY_QUALITY = 82;
export const PORTRAIT_THUMB_SIZE = 96;
export const PORTRAIT_THUMB_QUALITY = 78;
export const PORTRAIT_CROP_GRAVITY = { x: 0.5, y: 0.2 } as const;

export interface PortraitImageTransform {
  width?: number;
  height?: number;
  fit?: 'scale-down' | 'contain' | 'pad' | 'squeeze' | 'cover' | 'crop';
  gravity?:
    | 'face'
    | 'left'
    | 'right'
    | 'top'
    | 'bottom'
    | 'center'
    | 'auto'
    | 'entropy'
    | { x?: number; y?: number; mode?: 'remainder' | 'box-center' };
}

export interface PortraitImageOutputOptions {
  format: 'image/webp' | 'image/jpeg' | 'image/png';
  quality?: number;
}

export interface PortraitImageResponseLike {
  ok?: boolean;
  status?: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface PortraitImageResult {
  response(): PortraitImageResponseLike;
}

export interface PortraitImageTransformer {
  transform(options: PortraitImageTransform): PortraitImageTransformer;
  output(options: PortraitImageOutputOptions): Promise<PortraitImageResult>;
}

export interface PortraitImagesBinding {
  input(stream: ReadableStream<Uint8Array>): PortraitImageTransformer;
}

export interface PreparePortraitInput {
  bytes: Uint8Array;
  mime?: string;
  source: 'spotify' | 'manual';
}

export interface PreparePortraitOptions {
  images?: PortraitImagesBinding | null;
  maxInputBytes?: number;
}

export interface PreparedPortraitVariant {
  key: string;
  bytes: Uint8Array;
  contentType: ImageMime;
  width: number;
  height: number;
}

export interface PreparedPortraitResult {
  mode: 'fast_path' | 'images_binding' | 'node_fallback';
  hash: string;
  portraitKey: string;
  portraitKey96?: string;
  width: number;
  height: number;
  mime: ImageMime;
  variants: PreparedPortraitVariant[];
}

export function extensionForMime(mime: ImageMime): 'jpg' | 'png' | 'webp' {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/png') return 'png';
  return 'webp';
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function parsePngDimensions(bytes: Uint8Array): ImageDimensions {
  if (
    bytes.byteLength < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    throw new PortraitResizeError('invalid_image_header', 'Invalid or truncated PNG header');
  }
  const chunkLen = readUint32BE(bytes, 8);
  const isIhdr =
    bytes[12] === 0x49 && // I
    bytes[13] === 0x48 && // H
    bytes[14] === 0x44 && // D
    bytes[15] === 0x52; // R
  if (!isIhdr || chunkLen < 13) {
    throw new PortraitResizeError('invalid_image_header', 'PNG missing valid IHDR chunk');
  }
  const width = readUint32BE(bytes, 16);
  const height = readUint32BE(bytes, 20);
  if (width === 0 || height === 0) {
    throw new PortraitResizeError('invalid_image_header', 'PNG IHDR has zero dimensions');
  }
  return { width, height };
}

// Standard JPEG Start-of-Frame markers sharing the [len(2), precision(1), height(2), width(2)] layout.
const JPEG_SOF_MARKERS = new Set([
  0xc0, // SOF0 Baseline DCT
  0xc1, // SOF1 Extended sequential DCT
  0xc2, // SOF2 Progressive DCT
  0xc3, // SOF3 Lossless
  0xc5, // SOF5 Differential sequential DCT
  0xc6, // SOF6 Differential progressive DCT
  0xc7, // SOF7 Differential lossless
  0xc9, // SOF9 Extended sequential DCT (arithmetic)
  0xca, // SOF10 Progressive DCT (arithmetic)
  0xcb, // SOF11 Lossless (arithmetic)
  0xcd, // SOF13 Differential sequential DCT (arithmetic)
  0xce, // SOF14 Differential progressive DCT (arithmetic)
  0xcf, // SOF15 Differential lossless (arithmetic)
]);

function parseJpegDimensions(bytes: Uint8Array): ImageDimensions {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new PortraitResizeError('invalid_image_header', 'Invalid or truncated JPEG header');
  }
  let offset = 2;
  while (offset < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      throw new PortraitResizeError('invalid_image_header', 'Malformed JPEG marker stream');
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) {
      offset++;
    }
    if (offset >= bytes.byteLength) break;
    const marker = bytes[offset++];

    // Standalone markers with no length field.
    if (
      marker === 0x00 ||
      marker === 0x01 ||
      marker === 0xd8 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      continue;
    }
    // EOI or SOS (compressed entropy-coded scan data follows).
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }

    if (offset + 2 > bytes.byteLength) {
      throw new PortraitResizeError('invalid_image_header', 'Truncated JPEG segment length');
    }
    const segLen = readUint16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > bytes.byteLength) {
      throw new PortraitResizeError('invalid_image_header', 'Truncated JPEG segment payload');
    }

    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segLen < 7) {
        throw new PortraitResizeError('invalid_image_header', 'Truncated JPEG SOF segment');
      }
      const height = readUint16BE(bytes, offset + 3);
      const width = readUint16BE(bytes, offset + 5);
      if (width === 0 || height === 0) {
        throw new PortraitResizeError('invalid_image_header', 'JPEG SOF has zero dimensions');
      }
      return { width, height };
    }

    offset += segLen;
  }
  throw new PortraitResizeError('invalid_image_header', 'JPEG missing SOF dimension marker');
}

function parseWebpDimensions(bytes: Uint8Array): ImageDimensions {
  if (
    bytes.byteLength < 20 ||
    bytes[0] !== 0x52 || // R
    bytes[1] !== 0x49 || // I
    bytes[2] !== 0x46 || // F
    bytes[3] !== 0x46 || // F
    bytes[8] !== 0x57 || // W
    bytes[9] !== 0x45 || // E
    bytes[10] !== 0x42 || // B
    bytes[11] !== 0x50 // P
  ) {
    throw new PortraitResizeError('invalid_image_header', 'Invalid or truncated WebP header');
  }

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const fourcc = String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3],
    );
    const chunkSize = readUint32LE(bytes, offset + 4);
    const dataOffset = offset + 8;

    if (fourcc === 'VP8 ') {
      if (chunkSize < 10 || dataOffset + 10 > bytes.byteLength) {
        throw new PortraitResizeError('invalid_image_header', 'Truncated WebP VP8 frame header');
      }
      // Bit 0 of frame tag must be 0 (keyframe), start code bytes 3..5 must be 9D 01 2A.
      if (
        (bytes[dataOffset] & 0x01) !== 0 ||
        bytes[dataOffset + 3] !== 0x9d ||
        bytes[dataOffset + 4] !== 0x01 ||
        bytes[dataOffset + 5] !== 0x2a
      ) {
        throw new PortraitResizeError('invalid_image_header', 'Invalid WebP VP8 keyframe signature');
      }
      const width = (bytes[dataOffset + 6] | (bytes[dataOffset + 7] << 8)) & 0x3fff;
      const height = (bytes[dataOffset + 8] | (bytes[dataOffset + 9] << 8)) & 0x3fff;
      if (width === 0 || height === 0) {
        throw new PortraitResizeError('invalid_image_header', 'WebP VP8 has zero dimensions');
      }
      return { width, height };
    }

    if (fourcc === 'VP8L') {
      if (chunkSize < 5 || dataOffset + 5 > bytes.byteLength) {
        throw new PortraitResizeError('invalid_image_header', 'Truncated WebP VP8L header');
      }
      if (bytes[dataOffset] !== 0x2f) {
        throw new PortraitResizeError('invalid_image_header', 'Invalid WebP VP8L signature byte');
      }
      const bits = readUint32LE(bytes, dataOffset + 1);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return { width, height };
    }

    if (fourcc === 'VP8X') {
      if (chunkSize < 10 || dataOffset + 10 > bytes.byteLength) {
        throw new PortraitResizeError('invalid_image_header', 'Truncated WebP VP8X header');
      }
      const width =
        (bytes[dataOffset + 4] | (bytes[dataOffset + 5] << 8) | (bytes[dataOffset + 6] << 16)) + 1;
      const height =
        (bytes[dataOffset + 7] | (bytes[dataOffset + 8] << 8) | (bytes[dataOffset + 9] << 16)) + 1;
      return { width, height };
    }

    // RIFF chunks are padded to an even byte boundary.
    const nextOffset = dataOffset + chunkSize + (chunkSize & 1);
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  throw new PortraitResizeError('invalid_image_header', 'WebP missing VP8/VP8L/VP8X dimension chunk');
}

// Pure-TS binary dimension parser for JPEG (SOF0/SOF1/SOF2+), PNG (IHDR), and WebP (VP8/VP8L/VP8X).
// Enforces the minimum 64x64 dimension floor (docs/specs/artist-portraits.md §5.2).
export function parseImageDimensions(bytes: Uint8Array, mime: ImageMime): ImageDimensions {
  let dims: ImageDimensions;
  if (mime === 'image/jpeg') {
    dims = parseJpegDimensions(bytes);
  } else if (mime === 'image/png') {
    dims = parsePngDimensions(bytes);
  } else if (mime === 'image/webp') {
    dims = parseWebpDimensions(bytes);
  } else {
    throw new PortraitResizeError('invalid_mime', `Unsupported image MIME: ${String(mime)}`);
  }

  if (dims.width < PORTRAIT_MIN_DIMENSION || dims.height < PORTRAIT_MIN_DIMENSION) {
    throw new PortraitResizeError(
      'image_too_small',
      `Image dimensions ${dims.width}x${dims.height} are below minimum ${PORTRAIT_MIN_DIMENSION}x${PORTRAIT_MIN_DIMENSION}`,
    );
  }
  return dims;
}

// First 32 lowercase hex characters of SHA-256(bytes) (128-bit collision resistance).
// Uses Web Crypto API so output is identical across Cloudflare Workers and Node.js.
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  const arr = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 16; i++) {
    hex += arr[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function qualifiesForFastPath(params: {
  source: 'spotify' | 'manual';
  mime: ImageMime;
  width: number;
  height: number;
  byteLength: number;
}): boolean {
  if (params.source === 'manual') return false;
  if (params.mime !== 'image/jpeg' && params.mime !== 'image/webp') return false;
  if (params.byteLength <= 0 || params.byteLength > PORTRAIT_FAST_PATH_MAX_BYTES) return false;
  const min = Math.min(params.width, params.height);
  const max = Math.max(params.width, params.height);
  if (min < PORTRAIT_FAST_PATH_MIN_DIMENSION || max > PORTRAIT_FAST_PATH_MAX_DIMENSION) return false;
  return max / min <= PORTRAIT_FAST_PATH_MAX_RATIO;
}

function bytesToStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function runImagesTransform(
  images: PortraitImagesBinding,
  bytes: Uint8Array,
  size: number,
  quality: number,
): Promise<Uint8Array> {
  // Charged like a fetch, outside the try so a spent budget stays a BudgetExhausted (see storage.ts).
  currentBudget()?.take();
  try {
    const result = await images
      .input(bytesToStream(bytes))
      .transform({
        width: size,
        height: size,
        fit: 'cover',
        gravity: { x: PORTRAIT_CROP_GRAVITY.x, y: PORTRAIT_CROP_GRAVITY.y },
      })
      .output({
        format: 'image/webp',
        quality,
      });
    const res = result.response();
    if (res.ok === false) {
      throw new PortraitResizeError(
        'transform_failed',
        `Cloudflare Images transform returned HTTP ${res.status ?? 'error'}`,
      );
    }
    const out = new Uint8Array(await res.arrayBuffer());
    if (out.byteLength === 0) {
      throw new PortraitResizeError('transform_failed', 'Cloudflare Images transform produced empty output');
    }
    return out;
  } catch (err) {
    if (err instanceof PortraitResizeError) throw err;
    throw new PortraitResizeError(
      'transform_failed',
      `Cloudflare Images transform failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function detectPortraitMime(bytes: Uint8Array): ImageMime | null {
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return 'image/webp';
  }
  return null;
}

// Prepares content-hashed portrait object variant(s) according to docs/specs/artist-portraits.md §5.2:
// 1. Validates byte cap, magic bytes, optional MIME header match, and >= 64x64 dimensions.
// 2. Store-as-is fast path for compact square Spotify JPEG/WebP (skips env.IMAGES, single object).
// 3. Cloudflare Images binding (env.IMAGES) normalization into 256x256 (q82) + 96x96 (q78) WebP
//    with top-weighted face gravity { x: 0.5, y: 0.2 }.
// 4. Local Node dev fallback when env.IMAGES is absent (stores validated source bytes directly).
export async function preparePortraitVariants(
  input: PreparePortraitInput,
  opts: PreparePortraitOptions = {},
): Promise<PreparedPortraitResult> {
  const maxBytes = opts.maxInputBytes ?? PORTRAIT_MAX_INPUT_BYTES;
  if (input.bytes.byteLength === 0) {
    throw new PortraitResizeError('invalid_image_header', 'Empty image payload');
  }
  if (input.bytes.byteLength > maxBytes) {
    throw new PortraitResizeError(
      'download_too_large',
      `Image payload (${input.bytes.byteLength} bytes) exceeds ${maxBytes} byte limit`,
    );
  }

  const detected = detectPortraitMime(input.bytes);
  if (!detected) {
    throw new PortraitResizeError('invalid_mime', 'Unrecognized or unsupported image signature');
  }
  if (input.mime) {
    const normalizedMime = input.mime.split(';')[0].trim().toLowerCase();
    if (normalizedMime !== detected) {
      throw new PortraitResizeError(
        'invalid_mime',
        `Declared MIME "${normalizedMime}" does not match image signature "${detected}"`,
      );
    }
  }

  const dims = parseImageDimensions(input.bytes, detected);

  if (
    qualifiesForFastPath({
      source: input.source,
      mime: detected,
      width: dims.width,
      height: dims.height,
      byteLength: input.bytes.byteLength,
    })
  ) {
    const hash = await sha256Hex(input.bytes);
    const portraitKey = `artists/${hash}.${extensionForMime(detected)}`;
    return {
      mode: 'fast_path',
      hash,
      portraitKey,
      portraitKey96: undefined,
      width: dims.width,
      height: dims.height,
      mime: detected,
      variants: [
        {
          key: portraitKey,
          bytes: input.bytes,
          contentType: detected,
          width: dims.width,
          height: dims.height,
        },
      ],
    };
  }

  if (opts.images) {
    const primaryBytes = await runImagesTransform(
      opts.images,
      input.bytes,
      PORTRAIT_PRIMARY_SIZE,
      PORTRAIT_PRIMARY_QUALITY,
    );
    const thumbBytes = await runImagesTransform(
      opts.images,
      input.bytes,
      PORTRAIT_THUMB_SIZE,
      PORTRAIT_THUMB_QUALITY,
    );
    const hash = await sha256Hex(primaryBytes);
    const portraitKey = `artists/${hash}-256.webp`;
    const portraitKey96 = `artists/${hash}-96.webp`;
    return {
      mode: 'images_binding',
      hash,
      portraitKey,
      portraitKey96,
      width: PORTRAIT_PRIMARY_SIZE,
      height: PORTRAIT_PRIMARY_SIZE,
      mime: 'image/webp',
      variants: [
        {
          key: portraitKey,
          bytes: primaryBytes,
          contentType: 'image/webp',
          width: PORTRAIT_PRIMARY_SIZE,
          height: PORTRAIT_PRIMARY_SIZE,
        },
        {
          key: portraitKey96,
          bytes: thumbBytes,
          contentType: 'image/webp',
          width: PORTRAIT_THUMB_SIZE,
          height: PORTRAIT_THUMB_SIZE,
        },
      ],
    };
  }

  // Local Node dev fallback when env.IMAGES is absent.
  const hash = await sha256Hex(input.bytes);
  const portraitKey = `artists/${hash}.${extensionForMime(detected)}`;
  return {
    mode: 'node_fallback',
    hash,
    portraitKey,
    portraitKey96: undefined,
    width: dims.width,
    height: dims.height,
    mime: detected,
    variants: [
      {
        key: portraitKey,
        bytes: input.bytes,
        contentType: detected,
        width: dims.width,
        height: dims.height,
      },
    ],
  };
}

export const PORTRAIT_LARGE_SIZE = 640;
export const PORTRAIT_LARGE_QUALITY = 80;
export const PORTRAIT_LARGE_MIN_LONG_SIDE = 600;
export const PORTRAIT_LARGE_MIN_SHORT_SIDE = 420;
export const PORTRAIT_LARGE_MAX_RATIO = 1.6;

export interface PreparedLargePortrait {
  key: string;
  bytes: Uint8Array;
  contentType: ImageMime;
  // Short side of the stored variant.
  width: number;
}

// Prepares the large (up to 640 px) variant for banners and tiles (docs/specs/artist-photo-showcase.md §1).
// Returns null when the image is too small (long side < 600 px or short side < 420 px) or too
// stretched (ratio > 1.6): a small image is never upscaled.
// With env.IMAGES: square cover WebP capped at min(640, shortSide) (q80, gravity x 0.5 y 0.2).
// Without it (local Node dev): stores the validated source bytes under a -640 key.
export async function prepareLargePortraitVariant(
  input: PreparePortraitInput,
  opts: PreparePortraitOptions = {},
): Promise<PreparedLargePortrait | null> {
  const maxBytes = opts.maxInputBytes ?? PORTRAIT_MAX_INPUT_BYTES;
  if (input.bytes.byteLength === 0 || input.bytes.byteLength > maxBytes) return null;
  const detected = detectPortraitMime(input.bytes);
  if (!detected) return null;
  if (input.mime) {
    const normalizedMime = input.mime.split(';')[0].trim().toLowerCase();
    if (normalizedMime !== detected) return null;
  }
  let dims: ImageDimensions;
  try {
    dims = parseImageDimensions(input.bytes, detected);
  } catch {
    return null;
  }
  const shortSide = Math.min(dims.width, dims.height);
  const longSide = Math.max(dims.width, dims.height);
  if (
    longSide < PORTRAIT_LARGE_MIN_LONG_SIDE ||
    shortSide < PORTRAIT_LARGE_MIN_SHORT_SIDE ||
    longSide / shortSide > PORTRAIT_LARGE_MAX_RATIO
  ) {
    return null;
  }

  if (opts.images) {
    const size = Math.min(PORTRAIT_LARGE_SIZE, shortSide);
    const bytes = await runImagesTransform(opts.images, input.bytes, size, PORTRAIT_LARGE_QUALITY);
    const hash = await sha256Hex(bytes);
    return { key: `artists/${hash}-640.webp`, bytes, contentType: 'image/webp', width: size };
  }

  const hash = await sha256Hex(input.bytes);
  return {
    key: `artists/${hash}-640.${extensionForMime(detected)}`,
    bytes: input.bytes,
    contentType: detected,
    width: shortSide,
  };
}
