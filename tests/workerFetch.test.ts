import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleWorkerFetch, type WorkerFetchDeps } from '../src/server/worker/fetchHandler.ts';
import { MOVED_HOSTS, SITE_ORIGIN } from '../src/server/site/publicPaths.ts';
import type { PortraitStorage } from '../src/server/portraits/storage.ts';
import type { LogoStorage } from '../src/server/logos/storage.ts';

const VALID_SHA = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const VALID_PORTRAIT_KEY = `artists/${VALID_SHA}-256.webp`;
const VALID_LOGO_KEY = `logos/${VALID_SHA}-512.png`;

function baseDeps(overrides: Partial<WorkerFetchDeps> = {}): WorkerFetchDeps {
  return {
    frontDoor: async () => null,
    isSignedIn: async () => false,
    markSignedInHtml: async (res) => {
      const html = (await res.text()).replace('<html>', '<html data-signed-in="">');
      return new Response(html, { status: res.status, headers: res.headers });
    },
    assetsFetch: async (req) => new Response(`ASSET:${new URL(req.url).pathname}`, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    ensureServer: async () => {},
    handleNodeApi: async (req) => Response.json({ api: new URL(req.url).pathname, method: req.method }),
    ...overrides,
  };
}

function mockPortraitStorage(bytes = new Uint8Array([1, 2, 3])): PortraitStorage {
  return {
    async put() {},
    async get(key) {
      if (key !== VALID_PORTRAIT_KEY) return null;
      return { bytes, contentType: 'image/webp', etag: 'p-etag-1', size: bytes.byteLength };
    },
    async delete() {},
  };
}

function mockLogoStorage(bytes = new Uint8Array([4, 5, 6])): LogoStorage {
  return {
    async put() {},
    async get(key) {
      if (key !== VALID_LOGO_KEY) return null;
      return { bytes, contentType: 'image/png', etag: 'l-etag-1', size: bytes.byteLength };
    },
  };
}

test('moved host redirect runs before frontDoor', async () => {
  const movedHost = MOVED_HOSTS[0];
  let frontDoorCalled = false;
  const res = await handleWorkerFetch(
    new Request(`https://${movedHost}/app`),
    baseDeps({
      frontDoor: async () => {
        frontDoorCalled = true;
        return new Response('should not run', { status: 200 });
      },
    }),
  );
  assert.equal(frontDoorCalled, false);
  assert.ok(res.status === 301 || res.status === 308);
  assert.equal(res.headers.get('location'), `${SITE_ORIGIN}/app`);
});

test('frontDoor response short-circuits asset, portrait, logo, and API handlers', async () => {
  let assetsCalled = false;
  let apiCalled = false;
  const res = await handleWorkerFetch(
    new Request(`${SITE_ORIGIN}/s/abc123`),
    baseDeps({
      frontDoor: async () => new Response('share-page', { status: 200 }),
      assetsFetch: async () => {
        assetsCalled = true;
        return new Response('asset');
      },
      handleNodeApi: async () => {
        apiCalled = true;
        return new Response('api');
      },
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'share-page');
  assert.equal(assetsCalled, false);
  assert.equal(apiCalled, false);
});

test('/portraits/* serves stored portrait, returns 404 when missing or bucket unbound', async () => {
  const hit = await handleWorkerFetch(
    new Request(`${SITE_ORIGIN}/portraits/${VALID_PORTRAIT_KEY}`),
    baseDeps({ portraitStorage: () => mockPortraitStorage() }),
  );
  assert.equal(hit.status, 200);
  assert.equal(hit.headers.get('content-type'), 'image/webp');
  assert.deepEqual(new Uint8Array(await hit.arrayBuffer()), new Uint8Array([1, 2, 3]));

  const miss = await handleWorkerFetch(
    new Request(`${SITE_ORIGIN}/portraits/artists/ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff-256.webp`),
    baseDeps({ portraitStorage: () => mockPortraitStorage() }),
  );
  assert.equal(miss.status, 404);

  const noBucket = await handleWorkerFetch(
    new Request(`${SITE_ORIGIN}/portraits/${VALID_PORTRAIT_KEY}`),
    baseDeps({ portraitStorage: () => null }),
  );
  assert.equal(noBucket.status, 404);
});

test('/logos/* serves stored logo, rejects non-GET/HEAD with 405, and returns 404 when bucket unbound', async () => {
  const hit = await handleWorkerFetch(
    new Request(`${SITE_ORIGIN}/${VALID_LOGO_KEY}`),
    baseDeps({ logoStorage: () => mockLogoStorage() }),
  );
  assert.equal(hit.status, 200);
  assert.equal(hit.headers.get('content-type'), 'image/png');
  assert.deepEqual(new Uint8Array(await hit.arrayBuffer()), new Uint8Array([4, 5, 6]));

  const badMethod = await handleWorkerFetch(
    new Request(`${SITE_ORIGIN}/${VALID_LOGO_KEY}`, { method: 'POST' }),
    baseDeps({ logoStorage: () => mockLogoStorage() }),
  );
  assert.equal(badMethod.status, 405);
  assert.equal(badMethod.headers.get('allow'), 'GET, HEAD');

  const noBucket = await handleWorkerFetch(
    new Request(`${SITE_ORIGIN}/${VALID_LOGO_KEY}`),
    baseDeps({ logoStorage: () => null }),
  );
  assert.equal(noBucket.status, 404);
});

test('/demo unsigned fetches /app directly without markSignedInHtml or private no-store header', async () => {
  let marked = false;
  const seenPaths: string[] = [];
  const res = await handleWorkerFetch(
    new Request(`${SITE_ORIGIN}/demo`),
    baseDeps({
      isSignedIn: async () => false,
      markSignedInHtml: async (r) => {
        marked = true;
        return r;
      },
      assetsFetch: async (req) => {
        seenPaths.push(new URL(req.url).pathname);
        return new Response('<html>demo</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
      },
    }),
  );
  assert.deepEqual(seenPaths, ['/app']);
  assert.equal(marked, false);
  assert.equal(res.headers.get('cache-control'), null);
  assert.equal(await res.text(), '<html>demo</html>');
});

test('/demo signed-in rewrites HTML, sets Cache-Control: private, no-store, and appends Vary: Cookie', async () => {
  const res = await handleWorkerFetch(
    new Request(`${SITE_ORIGIN}/demo`),
    baseDeps({
      isSignedIn: async () => true,
      assetsFetch: async () => new Response('<html>demo</html>', { status: 200, headers: { 'Content-Type': 'text/html', Vary: 'Accept-Encoding' } }),
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.match(res.headers.get('vary') ?? '', /Accept-Encoding/);
  assert.match(res.headers.get('vary') ?? '', /Cookie/);
  assert.equal(await res.text(), '<html data-signed-in="">demo</html>');
});

test('non-/api static paths delegate straight to assetsFetch without starting server', async () => {
  let serverStarted = false;
  let apiCalled = false;
  const res = await handleWorkerFetch(
    new Request(`${SITE_ORIGIN}/assets/app.js`),
    baseDeps({
      ensureServer: async () => {
        serverStarted = true;
      },
      handleNodeApi: async () => {
        apiCalled = true;
        return new Response('api');
      },
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'ASSET:/assets/app.js');
  assert.equal(serverStarted, false);
  assert.equal(apiCalled, false);
});

test('GET /api/health succeeds even when ensureServer fails; non-GET calls ensureServer', async () => {
  let serverCalls = 0;
  const healthRes = await handleWorkerFetch(
    new Request(`${SITE_ORIGIN}/api/health`),
    baseDeps({
      healthStatus: () => ({ status: 'ok', timestamp: '2027-01-02T00:00:00.000Z' }),
      ensureServer: async () => {
        serverCalls += 1;
        throw new Error('boom');
      },
    }),
  );
  assert.equal(healthRes.status, 200);
  assert.deepEqual(await healthRes.json(), { status: 'ok', timestamp: '2027-01-02T00:00:00.000Z' });
  assert.equal(serverCalls, 0);

  const postHealthRes = await handleWorkerFetch(
    new Request(`${SITE_ORIGIN}/api/health`, { method: 'POST' }),
    baseDeps({
      ensureServer: async () => {
        serverCalls += 1;
        throw new Error('startup-error');
      },
    }),
  );
  assert.equal(postHealthRes.status, 503);
  assert.equal(serverCalls, 1);
});

test('ensureServer failure returns 503 JSON with secrets redacted', async () => {
  const prev = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'worker-secret-token-xyz';
  try {
    const res = await handleWorkerFetch(
      new Request(`${SITE_ORIGIN}/api/events`),
      baseDeps({
        ensureServer: async () => {
          throw new Error('Bad key: worker-secret-token-xyz');
        },
      }),
    );
    assert.equal(res.status, 503);
    const body = (await res.json()) as { error: string };
    assert.ok(!body.error.includes('worker-secret-token-xyz'));
    assert.ok(body.error.includes('REDACTED'));
  } finally {
    if (prev === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prev;
  }
});

test('/api/* including POST /api/logos delegates to handleNodeApi and is not intercepted by /logos/*', async () => {
  let logoAssetCalled = false;
  let apiCalled = false;
  const res = await handleWorkerFetch(
    new Request(`${SITE_ORIGIN}/api/logos`, { method: 'POST', body: JSON.stringify({ ok: true }) }),
    baseDeps({
      handleLogoAsset: async () => {
        logoAssetCalled = true;
        return new Response('wrong', { status: 405 });
      },
      handleNodeApi: async (req) => {
        apiCalled = true;
        return Response.json({ routed: new URL(req.url).pathname, method: req.method }, { status: 201 });
      },
    }),
  );
  assert.equal(logoAssetCalled, false);
  assert.equal(apiCalled, true);
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { routed: '/api/logos', method: 'POST' });
});
