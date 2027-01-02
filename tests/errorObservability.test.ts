import assert from 'node:assert/strict';
import test from 'node:test';
import { logServerError } from '../src/server/lineup/http.ts';
import { withR2ResponseCache, type R2ResponseCacheBucket } from '../src/server/lineup/responseCache.ts';
import type { LineupStore } from '../src/server/lineup/store/types.ts';

test('logServerError redacts secret env values and URL api_key query parameters', (t) => {
  const secret = 'super-secret-gemini-key-xyz987';
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = secret;
  t.after(() => {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  });

  const logged: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
  };
  t.after(() => {
    console.error = origError;
  });

  logServerError(
    'testOp',
    new Error(`upstream failed for https://example.com/data?api_key=url-secret-123 with ${secret}`),
  );

  assert.equal(logged.length, 1);
  assert.ok(!logged[0].includes(secret), 'must redact GEMINI_API_KEY env value');
  assert.ok(!logged[0].includes('url-secret-123'), 'must redact query api_key');
  assert.ok(logged[0].includes('REDACTED'), 'must substitute REDACTED marker');
});

test('withR2ResponseCache getCachedResponse and putCachedResponse degrade safely and redact secrets on error', async (t) => {
  const secret = 'r2-cache-secret-token-abc456';
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = secret;
  t.after(() => {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  });

  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '));
  };
  t.after(() => {
    console.warn = origWarn;
  });

  const failingBucket: R2ResponseCacheBucket = {
    async get() {
      throw new Error(`R2 get failed token=${secret}`);
    },
    async put() {
      throw new Error(`R2 put failed token=${secret}`);
    },
  };

  const base = {
    async getCachedResponse() {
      return null;
    },
    async putCachedResponse() {},
    async purgeCachedResponses() {
      return 0;
    },
  } as unknown as LineupStore;

  const store = withR2ResponseCache(base, failingBucket);

  const got = await store.getCachedResponse!('some-key', new Date('2026-12-01T00:00:00Z'));
  assert.equal(got, null, 'R2 read failure must fall back to null');

  await store.putCachedResponse!({
    key: 'some-key',
    sourceType: 'ticketmaster',
    status: 200,
    body: '{}',
    fetchedAt: '2026-12-01T00:00:00Z',
    expiresAt: '2026-12-02T00:00:00Z',
  });

  assert.equal(warnings.length, 2);
  for (const w of warnings) {
    assert.ok(!w.includes(secret), 'warning must never leak raw secret');
    assert.ok(w.includes('REDACTED'), 'warning must mark redacted secret');
  }
  assert.match(warnings[0], /R2 getCachedResponse failed/);
  assert.match(warnings[1], /R2 putCachedResponse failed/);
});
