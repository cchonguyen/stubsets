import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  genreTabFromParam,
  hintSeen,
  markHintSeen,
  NavStorage,
  openStripTab,
  PAGE_BLURB,
  PAGE_LABELS,
  PAGES,
  pageFromView,
  rememberedGenreTab,
  rememberedPage,
  rememberedStatsTab,
  rememberedTimelinePage,
  rememberGenreTab,
  rememberPage,
  rememberStatsTab,
  REMEMBER_KEY,
  sectionOf,
  statsTabFromParam,
  STRIP_BLURB,
  STRIP_LABELS,
  stripTabFor,
  stripTabsFor,
  subPagesFor,
  viewFor,
  buildManageSearch,
  parseManageParams,
  rememberManageSearch,
  rememberedManageSearch,
} from '../src/services/nav.ts';

const OWNER = { canManage: true };
const MEMBER = { canManage: false };

const memoryStorage = (initial: Record<string, string> = {}): NavStorage & { data: Record<string, string> } => {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
};

const EXPLORE = ['stats', 'month', 'heatmap', 'river', 'map', 'artists', 'genres'] as const;
const SHARE = ['poster', 'event-card', 'year-genres', 'most-seen', 'public-link'] as const;

test('every page belongs to its section, and Home and Log to none', () => {
  assert.equal(sectionOf('home'), null);
  assert.equal(sectionOf('log'), null);
  assert.equal(sectionOf('summary'), 'library');
  assert.equal(sectionOf('table'), 'library');
  assert.equal(sectionOf('manage'), 'library');
  for (const p of EXPLORE) assert.equal(sectionOf(p), 'explore');
  for (const p of SHARE) assert.equal(sectionOf(p), 'share');
});

test('owners see 3 Library subtabs, 7 Explore subtabs, and 5 Share subtabs', () => {
  assert.deepEqual(subPagesFor('library', OWNER), ['summary', 'table', 'manage']);
  assert.deepEqual(subPagesFor('explore', OWNER), [...EXPLORE]);
  assert.deepEqual(subPagesFor('share', OWNER), [...SHARE]);
});

test('members who cannot see Manage keep Shows and Table in Library, plus all Explore and Share pages', () => {
  assert.deepEqual(subPagesFor('library', MEMBER), ['summary', 'table']);
  assert.deepEqual(subPagesFor('explore', MEMBER), [...EXPLORE]);
  assert.deepEqual(subPagesFor('share', MEMBER), [...SHARE]);
});

test('Share is a top-level section with Gig Poster first, and legacy ?view=share opens poster', () => {
  assert.equal(sectionOf('poster'), 'share');
  assert.equal(PAGE_LABELS.poster, 'Gig Poster');
  assert.ok(PAGE_BLURB.poster.length > 0);
  assert.ok(PAGES.includes('poster'));
  assert.equal(pageFromView('share', OWNER), 'poster');
  assert.equal(pageFromView('share', MEMBER), 'poster');
  assert.equal(viewFor('poster'), 'view=poster');
});

test('legacy ?view=ranking routes map to artists, genres, and stats', () => {
  assert.equal(pageFromView('ranking', OWNER), 'artists');
  assert.equal(pageFromView('ranking', OWNER, 'artists'), 'artists');
  assert.equal(pageFromView('ranking', OWNER, 'genres'), 'genres');
  assert.equal(pageFromView('ranking', OWNER, 'people'), 'stats');
});

test('no view, and unknown or retired views, open Home', () => {
  assert.equal(pageFromView(null, OWNER), 'home');
  assert.equal(pageFromView('', OWNER), 'home');
  assert.equal(pageFromView('events', OWNER), 'home');
  assert.equal(pageFromView('timeline', OWNER), 'home');
  assert.equal(pageFromView('nonsense', OWNER), 'home');
  assert.equal(pageFromView('home', OWNER), 'home');
});

test('each page is named in the address by its page name', () => {
  assert.equal(pageFromView('table', OWNER), 'table');
  assert.equal(pageFromView('map', OWNER), 'map');
  assert.equal(pageFromView('agenda', OWNER), 'table');
  assert.equal(pageFromView('river', OWNER), 'river');
  assert.equal(pageFromView('summary', OWNER), 'summary');
  assert.equal(pageFromView('stats', OWNER), 'stats');
  assert.equal(pageFromView('artists', OWNER), 'artists');
  assert.equal(pageFromView('genres', OWNER), 'genres');
  assert.equal(pageFromView('log', OWNER), 'log');
  assert.equal(pageFromView('manage', OWNER), 'manage');
  assert.equal(pageFromView('public-link', OWNER), 'public-link');
  assert.equal(viewFor('map'), 'view=map');
  assert.equal(viewFor('summary'), 'view=summary');
  assert.equal(viewFor('home'), '');
});

test('a member opening ?view=manage lands on Shows (summary)', () => {
  assert.equal(pageFromView('manage', MEMBER), 'summary');
});

test('the address round-trips for every page the viewer can see', () => {
  for (const p of [...subPagesFor('library', OWNER), ...subPagesFor('explore', OWNER), ...subPagesFor('share', OWNER), 'log' as const]) {
    const view = viewFor(p).replace('view=', '');
    assert.equal(pageFromView(view, OWNER), p);
  }
});

test('the first visit to a section opens its first page (Shows, Stats, Gig Poster)', () => {
  assert.equal(rememberedPage('library', OWNER, memoryStorage()), 'summary');
  assert.equal(rememberedPage('explore', OWNER, memoryStorage()), 'stats');
  assert.equal(rememberedPage('share', OWNER, memoryStorage()), 'poster');
  assert.equal(rememberedPage('library', OWNER, null), 'summary');
});

test('a remembered subtab is reopened per section, not across sections', () => {
  const storage = memoryStorage();
  rememberPage('table', storage);
  rememberPage('map', storage);
  rememberPage('most-seen', storage);
  assert.equal(rememberedPage('library', OWNER, storage), 'table');
  assert.equal(rememberedPage('explore', OWNER, storage), 'map');
  assert.equal(rememberedPage('share', OWNER, storage), 'most-seen');
});

test('remembering standalone log does not disturb section memory', () => {
  const storage = memoryStorage();
  rememberPage('table', storage);
  rememberPage('log', storage);
  assert.equal(rememberedPage('library', OWNER, storage), 'table');
});

test('a remembered Manage falls back to Shows (summary) for a member', () => {
  const storage = memoryStorage();
  rememberPage('manage', storage);
  assert.equal(rememberedPage('library', OWNER, storage), 'manage');
  assert.equal(rememberedPage('library', MEMBER, storage), 'summary');
});

test('a remembered stale subtab falls back to the section first page', () => {
  assert.equal(rememberedPage('explore', OWNER, memoryStorage({ [REMEMBER_KEY]: JSON.stringify({ explore: 'timeline' }) })), 'stats');
  assert.equal(rememberedPage('explore', OWNER, memoryStorage({ [REMEMBER_KEY]: JSON.stringify({ explore: 'ranking' }) })), 'stats');
  assert.equal(rememberedPage('library', OWNER, memoryStorage({ [REMEMBER_KEY]: JSON.stringify({ library: 'share' }) })), 'summary');
  assert.equal(rememberedPage('explore', OWNER, memoryStorage({ [REMEMBER_KEY]: JSON.stringify({ explore: 'artists' }) })), 'artists');
});

test('a corrupt or blocked store is ignored instead of breaking the header', () => {
  assert.equal(rememberedPage('explore', OWNER, memoryStorage({ [REMEMBER_KEY]: '{not json' })), 'stats');
  assert.equal(rememberedPage('explore', OWNER, memoryStorage({ [REMEMBER_KEY]: '"text"' })), 'stats');
  const blocked: NavStorage = {
    getItem: () => {
      throw new Error('denied');
    },
    setItem: () => {
      throw new Error('denied');
    },
  };
  assert.equal(rememberedPage('explore', OWNER, blocked), 'stats');
  assert.doesNotThrow(() => rememberPage('map', blocked));
});

test("remembering one section keeps the other sections' choices", () => {
  const storage = memoryStorage();
  rememberPage('genres', storage);
  rememberPage('summary', storage);
  rememberPage('event-card', storage);
  assert.equal(rememberedPage('explore', OWNER, storage), 'genres');
  assert.equal(rememberedPage('library', OWNER, storage), 'summary');
  assert.equal(rememberedPage('share', OWNER, storage), 'event-card');
});

test('the icon-tab hint shows once: unseen until marked, and blocked storage never shows it again', () => {
  const storage = memoryStorage();
  assert.equal(hintSeen(storage), false);
  markHintSeen(storage);
  assert.equal(hintSeen(storage), true);
  assert.equal(hintSeen(null), false);
  assert.equal(hintSeen({ getItem: () => { throw new Error('denied'); }, setItem: () => undefined }), true);
});

test('pageFromView identifies manage view from complex query parameters', () => {
  const searchMine = '?view=manage&kind=venue&id=ven-99';
  const searchArchive = '?view=manage&scope=archive&section=editions&status=verified';
  assert.equal(pageFromView(new URLSearchParams(searchMine).get('view'), OWNER), 'manage');
  assert.equal(pageFromView(new URLSearchParams(searchArchive).get('view'), OWNER), 'manage');
  assert.equal(pageFromView(new URLSearchParams(searchArchive).get('view'), MEMBER), 'summary');
});

test('manage query persistence round trips via rememberedManageSearch and integrates with buildManageSearch', () => {
  const store = memoryStorage();
  assert.equal(rememberedManageSearch(store), null);

  const search = buildManageSearch({ scope: 'archive', section: 'editions', status: 'verified', q: 'fest' });
  rememberManageSearch(search, store);
  assert.equal(rememberedManageSearch(store), search);

  const parsed = parseManageParams(rememberedManageSearch(store)!);
  assert.equal(parsed.scope, 'archive');
  assert.equal(parsed.section, 'editions');
  assert.equal(parsed.status, 'verified');
  assert.equal(parsed.q, 'fest');

  assert.equal(pageFromView(new URLSearchParams(search).get('view'), OWNER), 'manage');
});

test('stripTabsFor returns 3 Library tabs, 4 Explore tabs (Stats first, Journey merged), and 5 flat Share tabs', () => {
  assert.deepEqual(stripTabsFor('library', OWNER), ['summary', 'table', 'manage']);
  assert.deepEqual(stripTabsFor('library', MEMBER), ['summary', 'table']);
  assert.deepEqual(stripTabsFor('explore', OWNER), ['stats', 'journey', 'artists', 'genres']);
  assert.deepEqual(stripTabsFor('explore', MEMBER), ['stats', 'journey', 'artists', 'genres']);
  assert.deepEqual(stripTabsFor('share', OWNER), ['poster', 'event-card', 'year-genres', 'most-seen', 'public-link']);
  assert.equal(STRIP_LABELS.summary, 'Shows');
  assert.equal(STRIP_LABELS.table, 'Archive');
  assert.equal(STRIP_LABELS.journey, 'Journey');
  assert.ok(STRIP_BLURB.journey.length > 0);
});

test('stripTabFor marks Journey active for all four Journey views (including map)', () => {
  for (const p of ['month', 'heatmap', 'river', 'map'] as const) {
    assert.equal(stripTabFor(p), 'journey');
  }
  assert.equal(stripTabFor('stats'), 'stats');
  assert.equal(stripTabFor('artists'), 'artists');
  assert.equal(stripTabFor('genres'), 'genres');
  assert.equal(stripTabFor('poster'), 'poster');
  assert.equal(stripTabFor('summary'), 'summary');
});

test('openStripTab(journey) defaults to month, remembers the last Journey view (including map), and ignores corrupt storage', () => {
  const storage = memoryStorage();
  assert.equal(openStripTab('journey', storage), 'month');
  assert.equal(openStripTab('stats', storage), 'stats');

  rememberPage('map', storage);
  rememberPage('stats', storage);
  assert.equal(rememberedPage('explore', OWNER, storage), 'stats');
  assert.equal(rememberedTimelinePage(storage), 'map');
  assert.equal(openStripTab('journey', storage), 'map');

  assert.equal(openStripTab('journey', memoryStorage({ [REMEMBER_KEY]: '{not json' })), 'month');
  const blocked: NavStorage = {
    getItem: () => {
      throw new Error('denied');
    },
    setItem: () => {
      throw new Error('denied');
    },
  };
  assert.equal(openStripTab('journey', blocked), 'month');
});

test('Stats and Genres sub-tab URL parsing and localStorage memory work safely', () => {
  const storage = memoryStorage();
  assert.equal(statsTabFromParam(null), null);
  assert.equal(statsTabFromParam('year'), 'year');
  assert.equal(statsTabFromParam('invalid'), null);
  assert.equal(statsTabFromParam(null, 'people'), 'rankings');
  assert.equal(rememberedStatsTab(storage), 'overview');
  rememberStatsTab('patterns', storage);
  assert.equal(rememberedStatsTab(storage), 'patterns');

  assert.equal(genreTabFromParam(null), null);
  assert.equal(genreTabFromParam('constellation'), 'constellation');
  assert.equal(genreTabFromParam('bad'), null);
  assert.equal(rememberedGenreTab(storage), 'breakdown');
  rememberGenreTab('story', storage);
  assert.equal(rememberedGenreTab(storage), 'story');
  // Remembered stats tab stays intact alongside genre tab
  assert.equal(rememberedStatsTab(storage), 'patterns');
});

test('artist page hash round-trips keys with spaces and symbols, and ignores other hashes', async () => {
  const { artistHash, artistKeyFromHash } = await import('../src/services/nav.ts');
  assert.equal(artistHash('above & beyond'), '#artist=above%20%26%20beyond');
  assert.equal(artistKeyFromHash(artistHash('above & beyond')), 'above & beyond');
  assert.equal(artistKeyFromHash('#artist='), null);
  assert.equal(artistKeyFromHash('#artist=%E0%A4%A'), null);
  assert.equal(artistKeyFromHash('#top'), null);
  assert.equal(artistKeyFromHash(''), null);
  assert.equal(artistKeyFromHash(null), null);
});
