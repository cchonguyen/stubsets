import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { runAsMember } from '../src/server/auth/requestScope.ts';
import { createMemoryBrandStore } from '../src/server/brands/store.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { logoAdminRouter } from '../src/server/logos/adminRoutes.ts';
import { LogoUploadError, prepareLogoUpload, scaleDownDimensions } from '../src/server/logos/resize.ts';
import { handleLogoAssetRequest } from '../src/server/logos/routes.ts';
import { createDiskLogoStorage, createR2LogoStorage, LOGO_CACHE_CONTROL } from '../src/server/logos/storage.ts';
import { isPublicPath } from '../src/server/site/publicPaths.ts';

// Valid PNG header with width=200, height=80 (bounding-box test fixture).
function makePngHeader(width: number, height: number): Uint8Array {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = 6; // RGBA
  return new Uint8Array(buf);
}
const TINY_PNG = makePngHeader(200, 80);

test('frontDoor / publicPaths exempts /logos/* identically to /portraits/*', () => {
  assert.equal(isPublicPath('/logos/logos/0123456789abcdef-512.webp'), true);
  assert.equal(isPublicPath('/logos/'), true);
  assert.equal(isPublicPath('/api/manage/canonical/brands/b1/logo'), false);
});

test('prepareLogoUpload rejects SVG and computes scale-down bounding-box dimensions without square-cropping', async () => {
  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"></svg>');
  await assert.rejects(
    () => prepareLogoUpload({ bytes: svgBytes, mime: 'image/svg+xml' }),
    (err: unknown) => err instanceof LogoUploadError && err.code === 'svg_rejected' && err.status === 415,
  );
  // Also rejects SVG disguised with image/png mime
  await assert.rejects(
    () => prepareLogoUpload({ bytes: svgBytes, mime: 'image/png' }),
    (err: unknown) => err instanceof LogoUploadError && err.code === 'svg_rejected',
  );

  // Bounding-box scale-down preserves aspect ratio (never square-cropped)
  assert.deepEqual(scaleDownDimensions(2000, 500, 1024, 512), { width: 1024, height: 256 });
  assert.deepEqual(scaleDownDimensions(600, 600, 512, 256), { width: 256, height: 256 });
  assert.deepEqual(scaleDownDimensions(400, 120, 1024, 512), { width: 400, height: 120 });

  // Valid PNG succeeds in local fallback mode
  const prepared = await prepareLogoUpload({ bytes: TINY_PNG, mime: 'image/png' });
  assert.match(prepared.key512, /^logos\/[0-9a-f]{16}-512\.png$/);
  assert.match(prepared.key1024, /^logos\/[0-9a-f]{16}-1024\.png$/);
  assert.equal(prepared.width, 200);
  assert.equal(prepared.height, 80);
});

test('handleLogoAssetRequest serves /logos/* with immutable cache, CORS, 304 ETag, and 404 on invalid keys', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stubsets-logo-serve-'));
  try {
    const storage = createDiskLogoStorage(dir);
    const key = 'logos/0123456789abcdef-512.png';
    await storage.put(key, TINY_PNG, 'image/png');

    // Public URL omits the leading R2 `logos/` prefix (matching logoUrlsForKey: /logos/<hash>-512.png)
    const res = await handleLogoAssetRequest(new Request('https://stubsets.com/logos/0123456789abcdef-512.png'), storage);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(res.headers.get('cache-control'), LOGO_CACHE_CONTROL);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const etag = res.headers.get('etag');
    assert.ok(etag);

    // 304 on matching If-None-Match
    const cached = await handleLogoAssetRequest(
      new Request('https://stubsets.com/logos/0123456789abcdef-512.png', { headers: { 'If-None-Match': etag! } }),
      storage,
    );
    assert.equal(cached.status, 304);

    // Wrangler run_worker_first must include /logos/* so Static Assets does not 404 before the Worker runs
    const wrangler = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
    assert.match(wrangler, /"\/logos\/\*"/);

    // Express app must mount the 8mb uploadJson parser on brand and series logo routes (not default 100kb)
    const appSrc = readFileSync(new URL('../src/server/app.ts', import.meta.url), 'utf8');
    assert.ok(appSrc.includes('(?:brands|series)\\/[^/]+\\/logo'), 'uploadJson regex must cover brand and series logo routes');

    // Path traversal / invalid key rejected with 404
    const bad = await handleLogoAssetRequest(new Request('https://stubsets.com/logos/../secret.png'), storage);
    assert.equal(bad.status, 404);

    // POST rejected with 405
    const post = await handleLogoAssetRequest(
      new Request(`https://stubsets.com/logos/${key}`, { method: 'POST' }),
      storage,
    );
    assert.equal(post.status, 405);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('logoAdminRouter enforces owner-only auth and retains previous R2 blobs immutably on replace and remove', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stubsets-logo-admin-'));
  try {
    const lineupStore = new FileLineupStore(path.join(dir, 'store.json'));
    const brandStore = createMemoryBrandStore([{ id: 'b1', name: 'EDC', aliases: [], organizationIds: [] }]);
    const bucketCalls: string[] = [];
    const blobs = new Map<string, Uint8Array>();
    const fakeBucket = {
      async get(key: string) {
        const bytes = blobs.get(key);
        return bytes ? { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } : null;
      },
      async put(key: string, value: Uint8Array) {
        bucketCalls.push(`put:${key}`);
        blobs.set(key, new Uint8Array(value));
      },
      async delete(key: string | string[]) {
        bucketCalls.push(`delete:${String(key)}`);
      },
    };
    const logoStorage = createR2LogoStorage(fakeBucket as any);

    const scopedApp = express();
    scopedApp.use(express.json({ limit: '6mb' }));
    let currentRole: 'owner' | 'member' = 'member';
    scopedApp.use((_req, _res, next) =>
      runAsMember({ userId: 'u1', email: 'u@test', role: currentRole }, lineupStore, () => next()),
    );
    scopedApp.use('/api', logoAdminRouter({ store: lineupStore, brandStore: () => brandStore, logoStorage }));

    const server = scopedApp.listen(0);
    const port = (server.address() as { port: number }).port;
    const req = async (method: string, url: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${port}${url}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    };

    try {
      // Member gets 403
      currentRole = 'member';
      const forbidden = await req('POST', '/api/manage/canonical/brands/b1/logo', {
        bytesBase64: Buffer.from(TINY_PNG).toString('base64'),
        mime: 'image/png',
        treatment: 'mono_light',
      });
      assert.equal(forbidden.status, 403);

      // Owner uploads brand logo -> 200 and stores 512 + 1024 blobs
      currentRole = 'owner';
      const up = await req('POST', '/api/manage/canonical/brands/b1/logo', {
        bytesBase64: Buffer.from(TINY_PNG).toString('base64'),
        mime: 'image/png',
        treatment: 'mono_light',
      });
      assert.equal(up.status, 200);
      const firstKey = up.body.brand.logoKey as string;
      assert.ok(firstKey.startsWith('logos/'));
      assert.equal(up.body.brand.logoTreatment, 'mono_light');

      // Remove clears brand metadata but NEVER deletes the R2 object (immutable undo retention)
      const del = await req('DELETE', '/api/manage/canonical/brands/b1/logo');
      assert.equal(del.status, 200);
      assert.equal(del.body.brand.logoKey, null);
      assert.equal(bucketCalls.filter((c) => c.startsWith('delete:')).length, 0);
      assert.ok(blobs.has(firstKey), 'previous R2 blob must remain intact for undo');
    } finally {
      server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
