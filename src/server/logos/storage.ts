import fs from 'node:fs/promises';
import path from 'node:path';
import { currentBudget } from '../lineup/budget';
import type { AllowedImageMime } from '../lineup/http';
import { sha256Hex } from '../portraits/resize';
import type { R2BucketLike } from '../portraits/storage';

export const LOGO_OBJECT_KEY_RE = /^logos\/[0-9a-f]{16,64}-(?:512|1024)\.(?:webp|png|jpg)$/;
export const LOGO_CACHE_CONTROL = 'public, max-age=31536000, immutable';

export function isValidLogoObjectKey(key: string): boolean {
  return LOGO_OBJECT_KEY_RE.test(key);
}

export function contentTypeForLogoKey(key: string): AllowedImageMime | null {
  if (!isValidLogoObjectKey(key)) return null;
  if (key.endsWith('.webp')) return 'image/webp';
  if (key.endsWith('.png')) return 'image/png';
  if (key.endsWith('.jpg')) return 'image/jpeg';
  return null;
}

export interface LogoStoredObject {
  bytes: Uint8Array;
  contentType: AllowedImageMime;
  etag: string;
  size: number;
}

export interface LogoStorage {
  get(key: string): Promise<LogoStoredObject | null>;
  put(key: string, bytes: Uint8Array, contentType: AllowedImageMime): Promise<void>;
}

function normalizeEtag(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/^W\//, '').replace(/^"+|"+$/g, '');
}

function assertValidLogoKeyAndMime(key: string, contentType?: AllowedImageMime): AllowedImageMime {
  const expected = contentTypeForLogoKey(key);
  if (!expected) throw new Error(`Invalid logo object key: ${key}`);
  if (contentType && contentType !== expected) {
    throw new Error(`Logo contentType "${contentType}" does not match key extension "${key}"`);
  }
  return expected;
}

// Reuses the existing PORTRAITS_BUCKET R2 binding under the logos/ prefix.
// Intentionally omits delete(): logo blobs are immutable so history undo never hits a 404.
export function createR2LogoStorage(bucket: R2BucketLike): LogoStorage {
  return {
    async get(key: string): Promise<LogoStoredObject | null> {
      const contentType = contentTypeForLogoKey(key);
      if (!contentType) return null;
      currentBudget()?.take();
      const obj = await bucket.get(key);
      if (!obj) return null;
      const bytes = new Uint8Array(await obj.arrayBuffer());
      const etag = normalizeEtag(obj.etag || obj.httpEtag) || (await sha256Hex(bytes));
      return {
        bytes,
        contentType,
        etag,
        size: bytes.byteLength,
      };
    },

    async put(key: string, bytes: Uint8Array, contentType: AllowedImageMime): Promise<void> {
      assertValidLogoKeyAndMime(key, contentType);
      currentBudget()?.take();
      await bucket.put(key, bytes, {
        httpMetadata: {
          contentType,
          cacheControl: LOGO_CACHE_CONTROL,
        },
      });
    },
  };
}

// Local disk storage for Node dev and unit tests.
export function createDiskLogoStorage(rootDir: string): LogoStorage {
  const resolveFile = (key: string): string => {
    assertValidLogoKeyAndMime(key);
    const full = path.resolve(rootDir, key);
    const base = path.resolve(rootDir) + path.sep;
    if (!full.startsWith(base)) throw new Error(`Logo key escapes rootDir: ${key}`);
    return full;
  };

  return {
    async get(key: string): Promise<LogoStoredObject | null> {
      const contentType = contentTypeForLogoKey(key);
      if (!contentType) return null;
      const file = resolveFile(key);
      try {
        const buf = await fs.readFile(file);
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        const etag = await sha256Hex(bytes);
        return { bytes, contentType, etag, size: bytes.byteLength };
      } catch (err: any) {
        if (err?.code === 'ENOENT') return null;
        throw err;
      }
    },

    async put(key: string, bytes: Uint8Array, contentType: AllowedImageMime): Promise<void> {
      assertValidLogoKeyAndMime(key, contentType);
      const file = resolveFile(key);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, bytes);
    },
  };
}
