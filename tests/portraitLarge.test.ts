// Large (640 px) portrait variant (docs/specs/artist-photo-showcase.md §1, Slice 62.1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { ArtistPortrait, FetchResponse, Fetcher } from '../src/server/lineup/types.ts';
import { enqueuePortraitResolution, runResolvePortraits } from '../src/server/portraits/job.ts';
import { prepareLargePortraitVariant } from '../src/server/portraits/resize.ts';
import { clearSpotifyTokenCache, selectSpotifyLargeImage } from '../src/server/portraits/spotify.ts';
import { createDiskPortraitStorage, isValidPortraitObjectKey } from '../src/server/portraits/storage.ts';
import { toPublicView } from '../src/server/portraits/memberRoutes.ts';
import { resolveArtistPortraits } from '../src/services/portraits.ts';

const NO_WAIT = async () => {};
const NOW = new Date('2026-12-08T12:00:00.000Z');

function jpeg(width: number, height: number, salt = 0): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, salt & 0xff,
    0xff, 0xd9,
  ]);
}

const tokenFetch: typeof fetch = async () =>
  new Response(JSON.stringify({ access_token: 'tok-lg', expires_in: 3600 }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

function spId(n: number): string {
  return `sp${String(n).padStart(20, '0')}`;
}

test('selectSpotifyLargeImage takes the largest image with long side >= 600, short side >= 420, and ratio <= 1.6', () => {
  assert.equal(selectSpotifyLargeImage(undefined), null);
  assert.equal(
    selectSpotifyLargeImage([
      { url: 'https://i.scdn.co/320', width: 320, height: 320 },
      { url: 'https://i.scdn.co/160', width: 160, height: 160 },
    ]),
    null,
  );
  assert.equal(selectSpotifyLargeImage([{ url: 'https://i.scdn.co/x', width: null, height: null }]), null);
  assert.equal(selectSpotifyLargeImage([{ url: 'https://i.scdn.co/wide', width: 1200, height: 640 }]), null);
  assert.equal(selectSpotifyLargeImage([{ url: 'https://i.scdn.co/thin', width: 640, height: 419 }]), null);
  assert.equal(selectSpotifyLargeImage([{ url: 'http://i.scdn.co/640', width: 640, height: 640 }]), null);
  assert.equal(
    selectSpotifyLargeImage([{ url: 'https://i.scdn.co/portrait', width: 532, height: 640 }])?.url,
    'https://i.scdn.co/portrait',
  );
  assert.equal(
    selectSpotifyLargeImage([{ url: 'https://i.scdn.co/4x3', width: 640, height: 480 }])?.url,
    'https://i.scdn.co/4x3',
  );
  assert.equal(
    selectSpotifyLargeImage([
      { url: 'https://i.scdn.co/320', width: 320, height: 320 },
      { url: 'https://i.scdn.co/640', width: 640, height: 640 },
      { url: 'https://i.scdn.co/1000', width: 1000, height: 1000 },
    ])?.url,
    'https://i.scdn.co/1000',
  );
});

test('prepareLargePortraitVariant accepts non-square 640px photos (>= 420 short side, <= 1.6 ratio), never stretches small ones, and keys -640', async () => {
  assert.equal(await prepareLargePortraitVariant({ bytes: jpeg(320, 320), source: 'spotify' }), null);
  assert.equal(await prepareLargePortraitVariant({ bytes: jpeg(599, 599), source: 'spotify' }), null);
  assert.equal(await prepareLargePortraitVariant({ bytes: jpeg(640, 419), source: 'spotify' }), null);
  assert.equal(await prepareLargePortraitVariant({ bytes: jpeg(1200, 640), source: 'spotify' }), null);

  const nonSquare = await prepareLargePortraitVariant({ bytes: jpeg(532, 640), mime: 'image/jpeg', source: 'spotify' });
  assert.ok(nonSquare);
  assert.equal(nonSquare.width, 532);
  assert.match(nonSquare.key, /^artists\/[0-9a-f]+-640\.jpg$/);

  const local = await prepareLargePortraitVariant({ bytes: jpeg(640, 640), mime: 'image/jpeg', source: 'spotify' });
  assert.ok(local);
  assert.match(local.key, /^artists\/[0-9a-f]+-640\.jpg$/);
  assert.equal(local.width, 640);
  assert.ok(isValidPortraitObjectKey(local.key));
  assert.ok(isValidPortraitObjectKey('artists/0123456789abcdef-640.webp'));
  assert.ok(!isValidPortraitObjectKey('artists/0123456789abcdef-641.webp'));
  // Declared MIME must match the bytes.
  assert.equal(await prepareLargePortraitVariant({ bytes: jpeg(640, 640), mime: 'image/png', source: 'spotify' }), null);
});

test('member view and resolver expose urlLg only when a large variant exists and it is not kept small', () => {
  const base: ArtistPortrait = {
    artistKey: 'fisher',
    portraitStatus: 'ready',
    portraitKey: 'artists/aaaaaaaaaaaaaaaa-256.webp',
    portraitKey96: 'artists/aaaaaaaaaaaaaaaa-96.webp',
    portraitSource: 'spotify',
    portraitLocked: false,
    updatedAt: NOW.toISOString(),
  };
  assert.equal(toPublicView(base)?.urlLg, undefined);
  const withLg = { ...base, portraitKeyLg: 'artists/bbbbbbbbbbbbbbbb-640.webp', lgWidth: 640 };
  assert.equal(toPublicView(withLg)?.urlLg, '/portraits/artists/bbbbbbbbbbbbbbbb-640.webp');
  assert.equal(toPublicView({ ...withLg, portraitKeepSmall: true })?.urlLg, undefined);

  const view = toPublicView(withLg)!;
  const direct = resolveArtistPortraits({ name: 'FISHER' }, { portraits: { fisher: view } });
  assert.equal(direct.items[0].urlLg, '/portraits/artists/bbbbbbbbbbbbbbbb-640.webp');
  const viaAlias = resolveArtistPortraits(
    { name: 'Paul Fisher' },
    { portraits: { fisher: view }, aliases: { 'paul fisher': 'FISHER' } },
  );
  assert.equal(viaAlias.items[0].urlLg, '/portraits/artists/bbbbbbbbbbbbbbbb-640.webp');
  const viaEgo = resolveArtistPortraits({ name: 'Ego' }, { portraits: { fisher: view }, alterEgoOf: { ego: 'fisher' } });
  assert.equal(viaEgo.items[0].urlLg, '/portraits/artists/bbbbbbbbbbbbbbbb-640.webp');
});

function spotifyFetcher(imagesFor: (n: number) => Array<{ url: string; width: number; height: number }>): Fetcher {
  return {
    async get(url): Promise<FetchResponse> {
      if (url.startsWith('https://musicbrainz.org/ws/2/artist/')) {
        const n = Number(/mbid-(\d+)/.exec(url)?.[1] ?? 0);
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            relations: [
              { type: 'free streaming', 'target-type': 'url', url: { resource: `https://open.spotify.com/artist/${spId(n)}` } },
            ],
          }),
        };
      }
      if (url.startsWith('https://api.spotify.com/v1/artists/')) {
        const id = url.slice('https://api.spotify.com/v1/artists/'.length);
        const n = Number(id.slice(2));
        return { url, status: 200, headers: {}, body: JSON.stringify({ id, images: imagesFor(n) }) };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  };
}

const binaryFetcher = async (url: string) => ({
  url,
  status: 200,
  contentType: 'image/jpeg' as const,
  bytes: url.endsWith('/640') || url.includes('-640') ? jpeg(640, 640, url.length) : jpeg(320, 320, url.length),
});

test('resolver stores the 640 variant beside the normal pick, and marks "none" when Spotify has no big image', async () => {
  clearSpotifyTokenCache();
  const dir = await mkdtemp(path.join(tmpdir(), 'portrait-lg-resolve-'));
  const store = new FileLineupStore(dir);
  const storage = createDiskPortraitStorage(dir);
  for (const n of [1, 2]) {
    await store.upsertArtist({ key: `artist-${n}`, name: `Artist ${n}`, mbid: `mbid-${n}`, resolvedAt: NOW.toISOString() });
  }
  const fetcher = spotifyFetcher((n) =>
    n === 1
      ? [
          { url: `https://i.scdn.co/a${n}-640`, width: 640, height: 640 },
          { url: `https://i.scdn.co/a${n}-320`, width: 320, height: 320 },
        ]
      : [{ url: `https://i.scdn.co/a${n}-320`, width: 320, height: 320 }],
  );
  const job = await enqueuePortraitResolution(store, NOW);
  await runResolvePortraits(job, {
    store,
    fetcher,
    now: () => NOW,
    portraitStorage: storage,
    spotifyClientId: 'cid-lg',
    spotifyClientSecret: 'sec-lg',
    tokenFetch,
    waitTurn: NO_WAIT,
    binaryFetcher,
  });
  const p1 = await store.getArtistPortrait('artist-1');
  assert.equal(p1?.portraitStatus, 'ready');
  assert.match(p1?.portraitKeyLg ?? '', /-640\.jpg$/);
  assert.equal(p1?.lgWidth, 640);
  assert.ok(await storage.get(p1!.portraitKeyLg!));
  assert.notEqual(p1?.portraitKey, p1?.portraitKeyLg);
  const p2 = await store.getArtistPortrait('artist-2');
  assert.equal(p2?.portraitStatus, 'ready');
  assert.equal(p2?.portraitKeyLg, undefined);
  assert.equal(p2?.lgWidth, 0);
});

test('backfill adds large variants to ready Spotify portraits, most-seen first, without touching the normal pick or locked rows', async () => {
  clearSpotifyTokenCache();
  const dir = await mkdtemp(path.join(tmpdir(), 'portrait-lg-backfill-'));
  const store = new FileLineupStore(dir);
  const storage = createDiskPortraitStorage(dir);
  const ready = (n: number, extra: Partial<ArtistPortrait> = {}): ArtistPortrait => ({
    artistKey: `artist-${n}`,
    mbid: `mbid-${n}`,
    portraitStatus: 'ready',
    portraitKey: `artists/${String(n).repeat(16).slice(0, 16)}-256.webp`,
    portraitSource: 'spotify',
    spotifyId: spId(n),
    portraitLocked: false,
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...extra,
  });
  for (let n = 1; n <= 7; n++) {
    await store.upsertArtist({ key: `artist-${n}`, name: `Artist ${n}`, mbid: `mbid-${n}`, resolvedAt: NOW.toISOString() });
  }
  await store.upsertArtistPortraits([
    ready(1),
    ready(2),
    ready(3),
    ready(4),
    ready(5, { portraitLocked: true }),
    ready(6),
    { ...ready(7), portraitStatus: 'suppressed', portraitKey: undefined, portraitLocked: true },
  ]);
  // No artist needs a normal portrait, so the job moves on to the large-variant pass.
  assert.equal((await store.listArtistsNeedingPortraits(10, NOW)).length, 0);
  const needing = await store.listPortraitsNeedingLarge!(10);
  assert.deepEqual(needing.map((r) => r.artistKey), ['artist-1', 'artist-2', 'artist-3', 'artist-4', 'artist-6']);

  const fetcher = spotifyFetcher((n) =>
    n === 3
      ? [{ url: `https://i.scdn.co/b${n}-300`, width: 300, height: 300 }]
      : [
          { url: `https://i.scdn.co/b${n}-640`, width: 640, height: 640 },
          { url: `https://i.scdn.co/b${n}-320`, width: 320, height: 320 },
        ],
  );
  const requeued: string[] = [];
  const job = await enqueuePortraitResolution(store, NOW);
  const after = await runResolvePortraits(job, {
    store,
    fetcher,
    now: () => NOW,
    portraitStorage: storage,
    spotifyClientId: 'cid-bf',
    spotifyClientSecret: 'sec-bf',
    tokenFetch,
    waitTurn: NO_WAIT,
    binaryFetcher,
    onRequeue: async (id) => {
      requeued.push(id);
    },
  });
  // Five rows handled in one run, so it asks for another pass.
  assert.equal(after.status, 'queued');
  assert.deepEqual(requeued, [job.id]);

  const p1 = await store.getArtistPortrait('artist-1');
  assert.equal(p1?.portraitKey, ready(1).portraitKey);
  assert.match(p1?.portraitKeyLg ?? '', /-640\.jpg$/);
  assert.equal(p1?.lgWidth, 640);
  const p3 = await store.getArtistPortrait('artist-3');
  assert.equal(p3?.portraitKeyLg, undefined);
  assert.equal(p3?.lgWidth, 0);
  assert.equal((await store.getArtistPortrait('artist-5'))?.portraitKeyLg, undefined);
  assert.equal((await store.getArtistPortrait('artist-7'))?.portraitStatus, 'suppressed');

  // Second run: only artist-6 is left, then the job finishes.
  const again = await runResolvePortraits((await store.getJob(job.id))!, {
    store,
    fetcher,
    now: () => NOW,
    portraitStorage: storage,
    spotifyClientId: 'cid-bf',
    spotifyClientSecret: 'sec-bf',
    tokenFetch,
    waitTurn: NO_WAIT,
    binaryFetcher,
  });
  assert.equal(again.status, 'confirmed');
  assert.match((await store.getArtistPortrait('artist-6'))?.portraitKeyLg ?? '', /-640\.jpg$/);
  assert.equal((await store.listPortraitsNeedingLarge!(10)).length, 0);
});

test('runResolvePortraits prioritizes large-variant backfill ahead of unfetched artists, then continues to normal resolution', async () => {
  clearSpotifyTokenCache();
  const dir = await mkdtemp(path.join(tmpdir(), 'portrait-lg-priority-'));
  const store = new FileLineupStore(dir);
  const storage = createDiskPortraitStorage(dir);

  // artist-1 already has a standard portrait but no large variant yet; artist-2 is unfetched.
  await store.upsertArtist({ key: 'artist-1', name: 'Artist 1', mbid: 'mbid-1', resolvedAt: NOW.toISOString() });
  await store.upsertArtist({ key: 'artist-2', name: 'Artist 2', mbid: 'mbid-2', resolvedAt: NOW.toISOString() });
  await store.upsertArtistPortraits([
    {
      artistKey: 'artist-1',
      mbid: 'mbid-1',
      portraitStatus: 'ready',
      portraitKey: 'artists/1111111111111111-256.webp',
      portraitSource: 'spotify',
      spotifyId: spId(1),
      portraitLocked: false,
      updatedAt: '2026-12-07T00:00:00.000Z',
    },
  ]);

  const fetcher = spotifyFetcher((n) => [
    { url: `https://i.scdn.co/p${n}-640`, width: 640, height: 640 },
    { url: `https://i.scdn.co/p${n}-320`, width: 320, height: 320 },
  ]);

  const requeued: string[] = [];
  const job = await enqueuePortraitResolution(store, NOW);

  // First run handles artist-1's large backfill and re-queues because artist-2 still needs a portrait.
  const first = await runResolvePortraits(job, {
    store,
    fetcher,
    now: () => NOW,
    portraitStorage: storage,
    spotifyClientId: 'cid-pri',
    spotifyClientSecret: 'sec-pri',
    tokenFetch,
    waitTurn: NO_WAIT,
    binaryFetcher,
    onRequeue: async (id) => {
      requeued.push(id);
    },
  });
  assert.equal(first.status, 'queued');
  assert.deepEqual(requeued, [job.id]);
  assert.match((await store.getArtistPortrait('artist-1'))?.portraitKeyLg ?? '', /-640\.jpg$/);
  assert.equal(await store.getArtistPortrait('artist-2'), null);

  // Second run has no large backfill left, so it resolves artist-2 normally (with its large variant too).
  const second = await runResolvePortraits((await store.getJob(job.id))!, {
    store,
    fetcher,
    now: () => NOW,
    portraitStorage: storage,
    spotifyClientId: 'cid-pri',
    spotifyClientSecret: 'sec-pri',
    tokenFetch,
    waitTurn: NO_WAIT,
    binaryFetcher,
  });
  assert.equal(second.status, 'confirmed');
  const p2 = await store.getArtistPortrait('artist-2');
  assert.equal(p2?.portraitStatus, 'ready');
  assert.match(p2?.portraitKeyLg ?? '', /-640\.jpg$/);
});
