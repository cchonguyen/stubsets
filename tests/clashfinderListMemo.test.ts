import assert from 'node:assert/strict';
import test from 'node:test';
import { clashfinderFinder, resetClashfinderListMemo } from '../src/server/events/details.ts';
import type { FetchResponse, Fetcher } from '../src/server/lineup/types.ts';

// A fetcher that counts the list downloads and answers with an empty list.
function countingFetcher() {
  const calls: string[] = [];
  const fetcher = {
    async get(url: string): Promise<FetchResponse> {
      calls.push(url);
      return { url, status: 200, headers: {}, body: '{}' };
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

test('the Clashfinder list is downloaded once and reused for a day', async () => {
  resetClashfinderListMemo();
  const { fetcher, calls } = countingFetcher();
  const q = { name: 'Some Festival', year: 2026 } as Parameters<typeof clashfinderFinder.find>[0];
  await clashfinderFinder.find(q, fetcher);
  await clashfinderFinder.find(q, fetcher);
  assert.equal(calls.length, 1);
});

test('a failed download is not remembered, so the next check tries again', async () => {
  resetClashfinderListMemo();
  let calls = 0;
  const fetcher = {
    async get(url: string): Promise<FetchResponse> {
      calls += 1;
      return { url, status: 503, headers: {}, body: '' };
    },
  } as unknown as Fetcher;
  const q = { name: 'Some Festival', year: 2026 } as Parameters<typeof clashfinderFinder.find>[0];
  await clashfinderFinder.find(q, fetcher);
  await clashfinderFinder.find(q, fetcher);
  assert.equal(calls, 2);
});

test('Find the lineup always downloads a fresh list and leaves it for the next Check details', async () => {
  const { clashfinderEventList } = await import('../src/server/lineup/adapters/clashfinder.ts');
  resetClashfinderListMemo();
  const { fetcher, calls } = countingFetcher();
  await clashfinderEventList(fetcher, { maxAgeMs: 0 });
  await clashfinderEventList(fetcher, { maxAgeMs: 0 });
  assert.equal(calls.length, 2, 'the lookup and the picker never reuse a cached list');
  const q = { name: 'Some Festival', year: 2026 } as Parameters<typeof clashfinderFinder.find>[0];
  await clashfinderFinder.find(q, fetcher);
  assert.equal(calls.length, 2, 'Check details reuses the list the lookup just downloaded');
});

test('SiteGround sg-captcha HTTP 202 reports a clear bot-challenge error without retrying immediately', async () => {
  const { clashfinderAdapter, clashfinderEventList } = await import('../src/server/lineup/adapters/clashfinder.ts');
  resetClashfinderListMemo();
  const prevUser = process.env.CLASHFINDER_USERNAME;
  const prevKey = process.env.CLASHFINDER_PUBLIC_KEY;
  process.env.CLASHFINDER_USERNAME = 'testuser';
  process.env.CLASHFINDER_PUBLIC_KEY = 'testkey';
  try {
    let calls = 0;
    const fetcher = {
      async get(url: string): Promise<FetchResponse> {
        calls += 1;
        return {
          url,
          status: 202,
          headers: { 'sg-captcha': 'challenge', 'content-type': 'text/html' },
          body: '<html><head><meta http-equiv="refresh" content="0;/.well-known/sgcaptcha/?r=%2Fdata%2Fevent%2Ftml2026w1.json"></head></html>',
        };
      },
    } as unknown as Fetcher;

    await assert.rejects(
      () =>
        clashfinderAdapter.collect({
          input: { eventName: 'Tomorrowland Belgium', year: 2026, lineupUrl: 'https://clashfinder.com/s/tml2026w1/' },
          editionKey: 'tomorrowland-belgium/2026',
          series: null,
          now: new Date('2026-12-27T01:00:00Z'),
          fetcher,
        }),
      /SiteGround sg-captcha, HTTP 202/,
    );
    assert.equal(calls, 1, 'bot challenge should not burn a second immediate fetch');

    await assert.rejects(
      () => clashfinderEventList(fetcher, { maxAgeMs: 0 }),
      /SiteGround sg-captcha, HTTP 202/,
    );
    assert.equal(calls, 2);
  } finally {
    if (prevUser === undefined) delete process.env.CLASHFINDER_USERNAME;
    else process.env.CLASHFINDER_USERNAME = prevUser;
    if (prevKey === undefined) delete process.env.CLASHFINDER_PUBLIC_KEY;
    else process.env.CLASHFINDER_PUBLIC_KEY = prevKey;
  }
});
