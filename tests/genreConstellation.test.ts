import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LoggedEvent, SeenAct } from '../src/server/events/types.ts';
import type { ArtistGenres, GenreVocabulary, VocabGenre } from '../src/server/events/genreTypes.ts';
import {
  BRIDGE_MIN_WEIGHT,
  bridgeEdgeColor,
  buildGenreConstellation,
  CONSTELLATION_VIEW_H,
  CONSTELLATION_VIEW_W,
  familyColor,
  INTRA_FALLBACK_MIN_WEIGHT,
  INTRA_MIN_WEIGHT,
  matchingConstellationKeys,
  UNSEEN_BRIDGE_MIN_WEIGHT,
} from '../src/services/genreConstellation.ts';

const act = (key: string, name: string, extra: Partial<SeenAct> = {}): SeenAct => ({
  key,
  name,
  from: 'you',
  ...extra,
});

function makeEvent(overrides: Partial<LoggedEvent> & { id: string; name: string; seen: LoggedEvent['seen'] }): LoggedEvent {
  return {
    attendance: 'went',
    startDate: '2026-05-01',
    year: 2026,
    month: 5,
    ...overrides,
  } as LoggedEvent;
}

function makeArtistGenres(key: string, name: string, styles: Array<{ style: string; weight: number; parent?: string }>): ArtistGenres {
  return {
    key,
    name,
    source: 'owner',
    checkedAt: '2026-05-01T00:00:00Z',
    genres: styles.map((s) => ({
      parent: s.parent ?? 'Electronic',
      style: s.style,
      weight: s.weight,
    })),
  };
}

function makeVocab(): GenreVocabulary {
  const genres: VocabGenre[] = [
    { key: 'macro:electronic', name: 'Electronic', level: 'macro', aliases: [], umbrellas: [] },
    { key: 'macro:pop', name: 'Pop', level: 'macro', aliases: [], umbrellas: [] },
    { key: 'family:house', name: 'House', level: 'family', primaryParent: 'macro:electronic', aliases: [], umbrellas: [] },
    { key: 'family:techno', name: 'Techno', level: 'family', primaryParent: 'macro:electronic', aliases: [], umbrellas: [] },
    { key: 'family:mainstreamdancepop', name: 'Mainstream & Dance Pop', level: 'family', primaryParent: 'macro:pop', aliases: [], umbrellas: [] },
    {
      key: 'deephouse',
      name: 'deep house',
      level: 'genre',
      primaryParent: 'family:house',
      tier: 'specific',
      aliases: [],
      umbrellas: [],
      relations: [
        { target: 'techhouse', type: 'adjacent', weight: 0.31, origin: 'artist_cooccur' },
        { target: 'minimalhouse', type: 'adjacent', weight: 0.1, origin: 'artist_cooccur' }, // below 0.13, eligible for 0.08 intra fallback
        { target: 'melodictechno', type: 'adjacent', weight: 0.15, origin: 'artist_cooccur' }, // cross-family bridge >= 0.13
        { target: 'dancepop', type: 'adjacent', weight: 0.11, origin: 'artist_cooccur' }, // cross-family < 0.13 -> excluded
        { target: 'afrohouse', type: 'adjacent', weight: 0.32, origin: 'curated' }, // unseen 1-step bridge >= 0.25
        { target: 'ukhouse', type: 'adjacent', weight: 0.2, origin: 'artist_cooccur' }, // unseen < 0.25 -> excluded from unseen bridges
      ],
    },
    {
      key: 'techhouse',
      name: 'tech house',
      level: 'genre',
      primaryParent: 'family:house',
      tier: 'specific',
      aliases: [],
      umbrellas: [],
      relations: [],
    },
    {
      key: 'minimalhouse',
      name: 'minimal house',
      level: 'genre',
      primaryParent: 'family:house',
      tier: 'specific',
      aliases: [],
      umbrellas: [],
      relations: [],
    },
    {
      key: 'melodictechno',
      name: 'melodic techno',
      level: 'genre',
      primaryParent: 'family:techno',
      tier: 'specific',
      aliases: [],
      umbrellas: [],
      relations: [],
    },
    {
      key: 'dancepop',
      name: 'dance pop',
      level: 'genre',
      primaryParent: 'family:mainstreamdancepop',
      tier: 'specific',
      aliases: [],
      umbrellas: [],
      relations: [],
    },
    {
      key: 'afrohouse',
      name: 'afro house',
      level: 'genre',
      primaryParent: 'family:house',
      tier: 'specific',
      aliases: [],
      umbrellas: [],
      relations: [],
    },
    {
      key: 'ukhouse',
      name: 'uk house',
      level: 'genre',
      primaryParent: 'family:house',
      tier: 'specific',
      aliases: [],
      umbrellas: [],
      relations: [],
    },
    {
      key: 'house',
      name: 'house',
      level: 'genre',
      primaryParent: 'family:house',
      tier: 'umbrella_fallback',
      aliases: [],
      umbrellas: [],
      relations: [],
    },
  ];
  return { genres };
}

test('empty events return an empty model without crashing', () => {
  const model = buildGenreConstellation([], new Map(), makeVocab());
  assert.equal(model.nodes.length, 0);
  assert.equal(model.edges.length, 0);
  assert.equal(model.totalSeenGenres, 0);
  assert.equal(model.totalSeenArtists, 0);
  assert.equal(model.availableUnseenCount, 0);
});

test('single genre is centered cleanly inside the canvas', () => {
  const events = [
    makeEvent({
      id: 'e1',
      name: 'Solo Show',
      seen: [act('artist-a', 'Artist A')],
    }),
  ];
  const byArtist = new Map<string, ArtistGenres>([
    ['artist-a', makeArtistGenres('artist-a', 'Artist A', [{ style: 'deep house', weight: 1 }])],
  ]);
  const model = buildGenreConstellation(events, byArtist, makeVocab());
  assert.equal(model.nodes.length, 1);
  assert.equal(model.nodes[0].x, CONSTELLATION_VIEW_W / 2);
  assert.equal(model.nodes[0].y, CONSTELLATION_VIEW_H / 2);
  assert.equal(model.nodes[0].artistCount, 1);
});

test('aggregates distinct seen artists, B2B sets, combo alias, and excludes planned/missed & umbrella_fallback', () => {
  const events = [
    makeEvent({
      id: 'e1',
      name: 'Warehouse Night',
      startDate: '2026-04-10',
      seen: [
        act('a1', 'Artist One', { b2b: ['a2'] }),
        act('a2', 'Artist Two', { b2b: ['a1'] }),
      ],
    }),
    makeEvent({
      id: 'e2',
      name: 'Combo Night',
      startDate: '2026-05-12',
      seen: [
        act('a3', 'Artist Three', { b2b: ['a4'], alias: 'Super Duo', slotId: 'slot-1' }),
        act('a4', 'Artist Four', { b2b: ['a3'], alias: 'Super Duo', slotId: 'slot-1' }),
      ],
    }),
    makeEvent({
      id: 'e-planned',
      name: 'Future Show',
      attendance: 'planned',
      seen: [act('a-future', 'Future Artist')],
    }),
    makeEvent({
      id: 'e-missed',
      name: 'Missed Show',
      attendance: 'missed',
      seen: [act('a-missed', 'Missed Artist')],
    }),
  ];

  const byArtist = new Map<string, ArtistGenres>([
    ['a1', makeArtistGenres('a1', 'Artist One', [{ style: 'deep house', weight: 0.6 }, { style: 'house', weight: 0.4 }])],
    ['a2', makeArtistGenres('a2', 'Artist Two', [{ style: 'deep house', weight: 1 }])],
    ['super duo', makeArtistGenres('super duo', 'Super Duo', [{ style: 'tech house', weight: 1 }])],
    ['a-future', makeArtistGenres('a-future', 'Future Artist', [{ style: 'dance pop', weight: 1 }])],
    ['a-missed', makeArtistGenres('a-missed', 'Missed Artist', [{ style: 'melodic techno', weight: 1 }])],
  ]);

  const model = buildGenreConstellation(events, byArtist, makeVocab());
  assert.equal(model.nodeByKey.has('house'), false, 'umbrella_fallback should be excluded when specific genres exist');
  assert.equal(model.nodeByKey.has('dancepop'), false, 'planned events excluded');
  assert.equal(model.nodeByKey.has('melodictechno'), false, 'missed events excluded');

  const deepHouse = model.nodeByKey.get('deephouse');
  assert.ok(deepHouse);
  assert.equal(deepHouse.artistCount, 2, 'B2B without combo genre counts both artists');
  assert.ok(Math.abs(deepHouse.sets - 1.6) < 1e-9, 'weighted sets should be 0.6 (a1) + 1.0 (a2) = 1.6');

  const techHouse = model.nodeByKey.get('techhouse');
  assert.ok(techHouse);
  assert.equal(techHouse.artistCount, 1, 'B2B with combo alias genre counts combo once');
  assert.equal(techHouse.artists[0].name, 'Super Duo');
});

test('falls back to umbrella_fallback genre when user has zero specific genres', () => {
  const events = [makeEvent({ id: 'e1', name: 'Umbrella Night', seen: [act('u1', 'Umbrella Act')] })];
  const byArtist = new Map<string, ArtistGenres>([
    ['u1', makeArtistGenres('u1', 'Umbrella Act', [{ style: 'house', weight: 1 }])],
  ]);
  const model = buildGenreConstellation(events, byArtist, makeVocab());
  assert.equal(model.nodes.length, 1);
  assert.equal(model.nodes[0].key, 'house');
});

test('classifies intra-family vs cross-family edges, applies 0.13 threshold, and adds 0.08 intra fallback', () => {
  assert.equal(BRIDGE_MIN_WEIGHT, 0.13);
  assert.equal(INTRA_MIN_WEIGHT, 0.13);
  assert.equal(INTRA_FALLBACK_MIN_WEIGHT, 0.08);
  assert.equal(UNSEEN_BRIDGE_MIN_WEIGHT, 0.25);

  const events = [
    makeEvent({
      id: 'e1',
      name: 'Multi Genre Fest',
      seen: [
        act('a1', 'A1'),
        act('a2', 'A2'),
        act('a3', 'A3'),
        act('a4', 'A4'),
        act('a5', 'A5'),
      ],
    }),
  ];
  const byArtist = new Map<string, ArtistGenres>([
    ['a1', makeArtistGenres('a1', 'A1', [{ style: 'deep house', weight: 1 }])],
    ['a2', makeArtistGenres('a2', 'A2', [{ style: 'tech house', weight: 1 }])],
    ['a3', makeArtistGenres('a3', 'A3', [{ style: 'minimal house', weight: 1 }])],
    ['a4', makeArtistGenres('a4', 'A4', [{ style: 'melodic techno', weight: 1 }])],
    ['a5', makeArtistGenres('a5', 'A5', [{ style: 'dance pop', weight: 1 }])],
  ]);

  const model = buildGenreConstellation(events, byArtist, makeVocab(), { includeUnseenBridges: false });
  const edge = (k1: string, k2: string) =>
    model.edges.find((e) => (e.source === k1 && e.target === k2) || (e.source === k2 && e.target === k1));

  assert.equal(edge('deephouse', 'techhouse')?.kind, 'intra');
  assert.equal(edge('deephouse', 'minimalhouse')?.kind, 'intra', 'fallback intra edge >= 0.08 keeps node connected');
  assert.equal(edge('deephouse', 'melodictechno')?.kind, 'bridge', 'cross-family >= 0.13 included');
  assert.equal(edge('deephouse', 'dancepop'), undefined, 'cross-family < 0.13 excluded');
  assert.equal(model.availableUnseenCount, 1, 'only afrohouse >= 0.25 qualifies');

  const withUnseen = buildGenreConstellation(events, byArtist, makeVocab(), { includeUnseenBridges: true });
  const afro = withUnseen.nodeByKey.get('afrohouse');
  assert.ok(afro);
  assert.equal(afro.unseenBridge, true);
  assert.equal(afro.seen, false);
  assert.equal(withUnseen.nodeByKey.has('ukhouse'), false);
});

test('caps seen genres according to limit (40 / 60 / all)', () => {
  const genres: VocabGenre[] = [
    { key: 'macro:electronic', name: 'Electronic', level: 'macro', aliases: [], umbrellas: [] },
    { key: 'family:house', name: 'House', level: 'family', primaryParent: 'macro:electronic', aliases: [], umbrellas: [] },
  ];
  const byArtist = new Map<string, ArtistGenres>();
  const seen: LoggedEvent['seen'] = [];

  for (let i = 0; i < 70; i++) {
    const gKey = `genre${i}`;
    genres.push({
      key: gKey,
      name: `genre ${i}`,
      level: 'genre',
      primaryParent: 'family:house',
      tier: 'specific',
      aliases: [],
      umbrellas: [],
      relations: i > 0 ? [{ target: `genre${i - 1}`, type: 'adjacent', weight: 0.3, origin: 'artist_cooccur' }] : [],
    });
    const aKey = `artist${i}`;
    seen.push(act(aKey, `Artist ${i}`));
    byArtist.set(aKey, makeArtistGenres(aKey, `Artist ${i}`, [{ style: `genre ${i}`, weight: 1 }]));
  }

  const events = [makeEvent({ id: 'big', name: 'Mega Fest', seen })];
  const vocab: GenreVocabulary = { genres };

  assert.equal(buildGenreConstellation(events, byArtist, vocab, { limit: 40 }).shownSeenGenres, 40);
  assert.equal(buildGenreConstellation(events, byArtist, vocab, { limit: 60 }).shownSeenGenres, 60);
  assert.equal(buildGenreConstellation(events, byArtist, vocab, { limit: 'all' }).shownSeenGenres, 70);
});

test('layout is deterministic, finite, bounded inside canvas, and avoids overlapping node circles', () => {
  const events = [
    makeEvent({
      id: 'e1',
      name: 'Det Fest',
      seen: [
        act('a1', 'A1'),
        act('a2', 'A2'),
        act('a3', 'A3'),
        act('a4', 'A4'),
        act('a5', 'A5'),
      ],
    }),
  ];
  const byArtist = new Map<string, ArtistGenres>([
    ['a1', makeArtistGenres('a1', 'A1', [{ style: 'deep house', weight: 1 }])],
    ['a2', makeArtistGenres('a2', 'A2', [{ style: 'tech house', weight: 1 }])],
    ['a3', makeArtistGenres('a3', 'A3', [{ style: 'minimal house', weight: 1 }])],
    ['a4', makeArtistGenres('a4', 'A4', [{ style: 'melodic techno', weight: 1 }])],
    ['a5', makeArtistGenres('a5', 'A5', [{ style: 'dance pop', weight: 1 }])],
  ]);

  const run1 = buildGenreConstellation(events, byArtist, makeVocab());
  const run2 = buildGenreConstellation(events, byArtist, makeVocab());

  assert.equal(run1.nodes.length, run2.nodes.length);
  for (let i = 0; i < run1.nodes.length; i++) {
    const a = run1.nodes[i];
    const b = run2.nodes[i];
    assert.equal(a.x, b.x);
    assert.equal(a.y, b.y);
    assert.equal(a.r, b.r);
    assert.equal(a.labelX, b.labelX);
    assert.equal(a.labelY, b.labelY);
    assert.ok(Number.isFinite(a.x) && a.x >= 0 && a.x <= CONSTELLATION_VIEW_W);
    assert.ok(Number.isFinite(a.y) && a.y >= 0 && a.y <= CONSTELLATION_VIEW_H);
  }

  for (let i = 0; i < run1.nodes.length; i++) {
    for (let j = i + 1; j < run1.nodes.length; j++) {
      const a = run1.nodes[i];
      const b = run1.nodes[j];
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      assert.ok(dist >= a.r + b.r - 0.5, `nodes ${a.key} and ${b.key} should not overlap`);
    }
  }
});

test('matchingConstellationKeys matches genres, families, and seen artists', () => {
  const events = [
    makeEvent({
      id: 'e1',
      name: 'Search Fest',
      seen: [
        act('adam', 'Adam Beyer'),
        act('fred', 'Fred again..'),
      ],
    }),
  ];
  const byArtist = new Map<string, ArtistGenres>([
    ['adam', makeArtistGenres('adam', 'Adam Beyer', [{ style: 'melodic techno', weight: 1 }])],
    ['fred', makeArtistGenres('fred', 'Fred again..', [{ style: 'deep house', weight: 0.7 }, { style: 'tech house', weight: 0.3 }])],
  ]);

  const model = buildGenreConstellation(events, byArtist, makeVocab());

  const byGenre = matchingConstellationKeys(model, 'techno');
  assert.ok(byGenre.matchedGenreKeys.has('melodictechno'));
  assert.equal(byGenre.matchedArtistName, null);

  const byArtistMatch = matchingConstellationKeys(model, 'fred again');
  assert.ok(byArtistMatch.matchedGenreKeys.has('deephouse'));
  assert.ok(byArtistMatch.matchedGenreKeys.has('techhouse'));
  assert.equal(byArtistMatch.matchedArtistName, 'Fred again..');
});

test('familyColor and bridgeEdgeColor return valid hex colors for dark & light themes with deterministic fallback', () => {
  const hexRe = /^#[0-9a-f]{6}$/i;
  for (const theme of ['dark', 'light'] as const) {
    assert.match(familyColor('House', theme), hexRe);
    assert.match(familyColor('Techno', theme), hexRe);
    assert.match(familyColor('Not grouped', theme), hexRe);
    assert.match(bridgeEdgeColor(theme), hexRe);

    const custom1 = familyColor('My Custom Scene', theme);
    const custom2 = familyColor('My Custom Scene', theme);
    assert.match(custom1, hexRe);
    assert.equal(custom1, custom2);
  }
  assert.notEqual(familyColor('House', 'dark'), familyColor('House', 'light'));
  assert.notEqual(bridgeEdgeColor('dark'), bridgeEdgeColor('light'));
});
