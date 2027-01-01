import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseManageParams,
  buildManageSearch,
  buildManageQuery,
  buildManageUrl,
  editionUrl,
  seriesUrl,
  canonicalArtistUrl,
  entityUrl,
  isModifiedClick,
  rememberManageSearch,
  rememberedManageSearch,
  MANAGE_QUERY_STORAGE_KEY,
  MANAGE_TABS,
  TOOL_AREA_LABEL,
  tabOfRoute,
  chipsFor,
  routeOfChip,
  toolGroups,
  MANAGE_TOOLS,
} from '../src/services/manageNav.ts';
import type { NavStorage } from '../src/services/nav.ts';

const memoryStorage = (initial: Record<string, string> = {}): NavStorage & { data: Record<string, string> } => {
  const data = { ...initial };
  return {
    data,
    getItem: (key: string) => data[key] ?? null,
    setItem: (key: string, value: string) => {
      data[key] = value;
    },
  };
};

test('parseManageParams defaults to scope mine with empty or bare search', () => {
  assert.deepEqual(parseManageParams(''), { scope: 'mine' });
  assert.deepEqual(parseManageParams('?'), { scope: 'mine' });
  assert.deepEqual(parseManageParams('?view=manage'), { scope: 'mine' });
  assert.deepEqual(parseManageParams('/app?view=manage'), { scope: 'mine' });
  assert.deepEqual(parseManageParams('?scope=mine'), { scope: 'mine' });
  assert.deepEqual(parseManageParams('?scope=unexpected'), { scope: 'mine' });
});

test('parseManageParams sets scope archive and defaults section to editions', () => {
  assert.deepEqual(parseManageParams('?scope=archive'), { scope: 'archive', section: 'editions' });
  assert.deepEqual(parseManageParams('/app?view=manage&scope=archive'), { scope: 'archive', section: 'editions' });
  assert.deepEqual(parseManageParams('?scope=archive&section=unknown_section'), { scope: 'archive', section: 'editions' });
});

test('parseManageParams accepts valid archive sections', () => {
  for (const section of ['artists', 'series', 'editions', 'lookups', 'changes'] as const) {
    const res = parseManageParams(`?scope=archive&section=${section}`);
    assert.equal(res.scope, 'archive');
    assert.equal(res.section, section);
  }
});

test('parseManageParams extracts series slug and seriesUrl builds archive series link', () => {
  const res = parseManageParams('?scope=archive&section=series&series=coachella&q=fest');
  assert.deepEqual(res, {
    scope: 'archive',
    section: 'series',
    series: 'coachella',
    q: 'fest',
  });
  assert.equal(seriesUrl('coachella'), '/app?view=manage&scope=archive&section=series&series=coachella');
});

test('parseManageParams extracts and trims entity kind and id', () => {
  assert.deepEqual(parseManageParams('?view=manage&kind=venue&id=v-123'), {
    scope: 'mine',
    kind: 'venue',
    id: 'v-123',
  });
  assert.deepEqual(parseManageParams('?kind=%20artist%20&id=%20a-456%20'), {
    scope: 'mine',
    kind: 'artist',
    id: 'a-456',
  });
  // Empty or whitespace-only params are omitted
  assert.deepEqual(parseManageParams('?kind=&id=%20'), { scope: 'mine' });
});

test('parseManageParams extracts valid edition status and filters invalid status', () => {
  for (const status of ['all', 'verified', 'provisional', 'draft'] as const) {
    const res = parseManageParams(`?scope=archive&status=${status}`);
    assert.equal(res.status, status);
  }
  const invalid = parseManageParams('?scope=archive&status=bogus');
  assert.equal(invalid.status, undefined);
});

test('parseManageParams extracts edition, artist, and q queries with trimming', () => {
  const res = parseManageParams('?scope=archive&section=editions&edition=ed-99&artist=Radiohead&q=Glastonbury');
  assert.deepEqual(res, {
    scope: 'archive',
    section: 'editions',
    edition: 'ed-99',
    artist: 'Radiohead',
    q: 'Glastonbury',
  });

  const emptyStrings = parseManageParams('?scope=archive&edition=%20&artist=&q=%20%20');
  assert.deepEqual(emptyStrings, {
    scope: 'archive',
    section: 'editions',
  });
});

test('buildManageSearch and buildManageUrl generate clean query strings omitting default values', () => {
  assert.equal(buildManageSearch(), '?view=manage');
  assert.equal(buildManageSearch({ scope: 'mine' }), '?view=manage');
  assert.equal(buildManageSearch({ status: 'all' }), '?view=manage');
  assert.equal(buildManageSearch({ q: '' }), '?view=manage');
  assert.equal(buildManageSearch({ q: '   ' }), '?view=manage');

  assert.equal(buildManageUrl(), '/app?view=manage');
  assert.equal(buildManageUrl({}, '/custom'), '/custom?view=manage');
  assert.equal(buildManageQuery(), '?view=manage');
});

test('buildManageSearch includes explicit scope archive and archive sections', () => {
  const search = buildManageSearch({ scope: 'archive', section: 'artists', artist: 'LCD Soundsystem' });
  assert.equal(search, '?view=manage&scope=archive&section=artists&artist=LCD+Soundsystem');

  const withStatus = buildManageSearch({
    scope: 'archive',
    section: 'editions',
    status: 'verified',
    q: 'Coachella',
  });
  assert.equal(withStatus, '?view=manage&scope=archive&section=editions&status=verified&q=Coachella');
});

test('editionUrl produces canonical shared edition URL with optional extra state', () => {
  assert.equal(
    editionUrl('ed-101'),
    '/app?view=manage&scope=archive&section=editions&edition=ed-101'
  );
  assert.equal(
    editionUrl('ed-101', { status: 'verified', q: 'fest' }),
    '/app?view=manage&scope=archive&section=editions&edition=ed-101&status=verified&q=fest'
  );
});

test('canonicalArtistUrl produces canonical artist URL with optional extra state', () => {
  assert.equal(
    canonicalArtistUrl('Portishead'),
    '/app?view=manage&scope=archive&section=artists&artist=Portishead'
  );
  assert.equal(
    canonicalArtistUrl('Portishead', { q: 'Roseland' }),
    '/app?view=manage&scope=archive&section=artists&artist=Portishead&q=Roseland'
  );
});

test('entityUrl produces local entity inspector URL under default mine scope', () => {
  assert.equal(
    entityUrl('artist', 'art-50'),
    '/app?view=manage&kind=artist&id=art-50'
  );
  assert.equal(
    entityUrl('venue', 'ven-77'),
    '/app?view=manage&kind=venue&id=ven-77'
  );
  assert.equal(
    entityUrl('series', 'ser-1', { q: 'summer' }),
    '/app?view=manage&kind=series&id=ser-1&q=summer'
  );
});

test('isModifiedClick detects modifier keys and non-left clicks correctly', () => {
  // Normal primary click
  assert.equal(isModifiedClick({ button: 0 }), false);
  assert.equal(isModifiedClick({}), false);
  assert.equal(isModifiedClick({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }), false);

  // Non-primary clicks
  assert.equal(isModifiedClick({ button: 1 }), true); // middle click
  assert.equal(isModifiedClick({ button: 2 }), true); // right click

  // Modifiers
  assert.equal(isModifiedClick({ button: 0, metaKey: true }), true);
  assert.equal(isModifiedClick({ button: 0, ctrlKey: true }), true);
  assert.equal(isModifiedClick({ button: 0, shiftKey: true }), true);
  assert.equal(isModifiedClick({ button: 0, altKey: true }), true);
  assert.equal(isModifiedClick({ metaKey: true }), true);
  assert.equal(isModifiedClick({ ctrlKey: true }), true);
});

test('rememberManageSearch and rememberedManageSearch save and restore manage query string', () => {
  const store = memoryStorage();
  assert.equal(rememberedManageSearch(store), null);

  const query = '?view=manage&scope=archive&section=editions&edition=ed-42';
  rememberManageSearch(query, store);
  assert.equal(store.data[MANAGE_QUERY_STORAGE_KEY], query);
  assert.equal(rememberedManageSearch(store), query);

  // Overwriting with new query
  const query2 = '?view=manage&kind=artist&id=art-9';
  rememberManageSearch(query2, store);
  assert.equal(rememberedManageSearch(store), query2);
});

test('rememberManageSearch handles null and throwing storage gracefully', () => {
  assert.doesNotThrow(() => rememberManageSearch('?view=manage', null));
  assert.equal(rememberedManageSearch(null), null);

  const blocked: NavStorage = {
    getItem: () => {
      throw new Error('Storage blocked');
    },
    setItem: () => {
      throw new Error('Storage blocked');
    },
  };

  assert.doesNotThrow(() => rememberManageSearch('?view=manage', blocked));
  assert.equal(rememberedManageSearch(blocked), null);
});

test('every Manage chip route maps back to its own tab and chip', () => {
  for (const tab of MANAGE_TABS) {
    for (const chip of tab.chips) {
      assert.deepEqual(tabOfRoute(chip.route), { tab: tab.id, chip: chip.id });
      assert.deepEqual(routeOfChip(tab.id, chip.id), chip.route);
    }
  }
});

test('old Manage URLs open the matching tab and chip', () => {
  const at = (search: string) => {
    const r = parseManageParams(search);
    return tabOfRoute(r);
  };
  assert.deepEqual(at('?view=manage&scope=archive&section=brands'), { tab: 'festivals', chip: 'brands' });
  assert.deepEqual(at('?view=manage&kind=place'), { tab: 'venues', chip: 'places' });
  assert.deepEqual(at('?view=manage'), { tab: 'artists', chip: 'mine' });
  assert.deepEqual(at('?view=manage&scope=archive'), { tab: 'festivals', chip: 'editions' });
  assert.deepEqual(at('?view=manage&kind=health'), { tab: 'needs', chip: 'health' });
  assert.deepEqual(at('?view=manage&kind=review'), { tab: 'needs', chip: 'review' });
  assert.deepEqual(at('?view=manage&scope=archive&section=changes'), { tab: 'activity', chip: 'changes' });
});

test('AI reads and Finders chips open under Activity for the owner only', () => {
  assert.deepEqual(tabOfRoute({ scope: 'mine', kind: 'reader' }), { tab: 'activity', chip: 'reader' });
  assert.deepEqual(tabOfRoute({ scope: 'mine', kind: 'finders' }), { tab: 'activity', chip: 'finders' });
  assert.deepEqual(chipsFor('activity', true).map((c) => c.id), ['history', 'changes', 'reader', 'finders']);
  assert.deepEqual(chipsFor('activity', false).map((c) => c.id), ['history']);
});

test('chipsFor hides owner-only chips from members', () => {
  assert.deepEqual(chipsFor('artists', false).map((c) => c.id), ['mine', 'groups']);
  assert.deepEqual(chipsFor('artists', true).map((c) => c.id), ['all', 'mine', 'groups', 'photos', 'lookalikes']);
  assert.deepEqual(chipsFor('genres', false), []);
});

test('Artists chips open the new Group projects, Needs a photo and Look-alikes screens', () => {
  assert.deepEqual(tabOfRoute({ scope: 'mine', kind: 'groups' }), { tab: 'artists', chip: 'groups' });
  assert.deepEqual(tabOfRoute({ scope: 'archive', section: 'photos' }), { tab: 'artists', chip: 'photos' });
  assert.deepEqual(tabOfRoute({ scope: 'archive', section: 'lookalikes' }), { tab: 'artists', chip: 'lookalikes' });
});

test('photos section survives parse and build round-trip', () => {
  const search = buildManageSearch({ scope: 'archive', section: 'photos' });
  assert.equal(search, '?view=manage&scope=archive&section=photos');
  assert.deepEqual(parseManageParams(search), { scope: 'archive', section: 'photos' });
});

test('Needs you starts with To review for the owner and Data health for a member', () => {
  assert.deepEqual(chipsFor('needs', true).map((c) => c.id), ['review', 'health', 'lookups']);
  assert.equal(chipsFor('needs', true)[0].id, 'review');
  assert.deepEqual(chipsFor('needs', false).map((c) => c.id), ['health']);
  assert.equal(chipsFor('needs', false)[0].id, 'health');
});

test('Tools menu: a member gets no tool groups', () => {
  assert.deepEqual(toolGroups('artists', false), []);
});

test('Tools menu: on Artists the Artists group comes first and all four areas appear', () => {
  const groups = toolGroups('artists', true);
  assert.equal(groups[0].area, 'artists');
  assert.equal(groups[0].here, true);
  assert.deepEqual(groups.map((g) => g.area), ['artists', 'festivals', 'venues', 'genres']);
  assert.equal(groups.slice(1).every((g) => !g.here), true);
});

test('Tools menu: on Needs you no group is here and the order is catalog order', () => {
  const groups = toolGroups('needs', true);
  assert.equal(groups.some((g) => g.here), false);
  assert.deepEqual(groups.map((g) => g.area), ['artists', 'festivals', 'venues', 'genres']);
  assert.deepEqual(groups.flatMap((g) => g.tools.map((t) => t.id)), MANAGE_TOOLS.map((t) => t.id));
});

test('Tools menu: on Genres the Genres group is first and has no genre-files tool', () => {
  const groups = toolGroups('genres', true);
  assert.equal(groups[0].area, 'genres');
  assert.equal(groups[0].here, true);
  assert.equal(groups[0].tools.some((t) => t.id === 'genre-files'), false);
  assert.equal(groups.flatMap((g) => g.tools).some((t) => t.id === 'genre-files'), false);
});

test('Manage tab and tool area labels show Events and Places', () => {
  assert.equal(MANAGE_TABS.find((t) => t.id === 'festivals')?.label, 'Events');
  assert.equal(MANAGE_TABS.find((t) => t.id === 'venues')?.label, 'Places');
  assert.equal(TOOL_AREA_LABEL.festivals, 'Events');
  assert.equal(TOOL_AREA_LABEL.venues, 'Places');
});
