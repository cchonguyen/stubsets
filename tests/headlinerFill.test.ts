import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { undoEditionChange } from '../src/server/canon/editions.ts';
import {
  applyHeadlinerFill,
  previewHeadlinerFill,
  suggestEditionHeadliners,
} from '../src/server/entities/headlinerFill.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import type { Edition, EditionPerformance } from '../src/server/lineup/types.ts';
import { fakeSupabase, inWorkerBudget } from './helpers/fakeSupabase.ts';

const perf = (name: string, over: Partial<EditionPerformance> = {}): EditionPerformance => ({
  artistKey: name.toLowerCase(),
  name,
  days: [],
  stages: [],
  status: 'billed',
  confidence: 1,
  sources: [],
  ...over,
});

const edition = (id: string, name: string, over: Partial<Edition> = {}): Edition => ({
  id,
  key: `${id}/2025`,
  year: 2025,
  name,
  startDate: '2025-06-28',
  endDate: '2025-06-28',
  status: 'verified',
  performances: [],
  updatedAt: '2026-12-29T00:00:00.000Z',
  ...over,
});

test('suggestEditionHeadliners classifies clean vs confirm matches and excludes festivals, brands, tours, and tribute titles', () => {
  // Clean: support-only bill matching edition name on whole-word boundary
  const zedd = suggestEditionHeadliners(
    edition('e1', 'Zedd Pride Weekend Block Party'),
    [perf('Zedd'), perf('Joel Corry', { billing: 'support' })],
  );
  assert.equal(zedd?.tier, 'clean');
  assert.deepEqual(zedd?.artistKeys, ['zedd']);

  // Confirm (unchecked): support-only bill where sole unmarked act does NOT match edition name
  const mismatch = suggestEditionHeadliners(
    edition('e2', 'Summer Warehouse Night'),
    [perf('Zedd'), perf('Joel Corry', { billing: 'support' })],
  );
  assert.equal(mismatch?.tier, 'confirm');
  assert.deepEqual(mismatch?.artistKeys, ['zedd']);

  // Confirm (unchecked): multiple acts match edition title (co-headline)
  const cohead = suggestEditionHeadliners(
    edition('e3', 'Porter Robinson and Madeon Live'),
    [perf('Porter Robinson'), perf('Madeon')],
  );
  assert.equal(cohead?.tier, 'confirm');
  assert.deepEqual(cohead?.artistKeys, ['porter robinson', 'madeon']);

  // Clean: Stage-1-only 0-act edition matching canonical artist catalog
  const stage1 = suggestEditionHeadliners(
    edition('e4', 'Martin Garrix'),
    [],
    new Map([['martin garrix', 'Martin Garrix']]),
  );
  assert.equal(stage1?.tier, 'clean');
  assert.deepEqual(stage1?.artistKeys, ['martin garrix']);

  // Excluded: festival, brand-precedence, tour with seriesArtistKeys, tribute night, already has artistKeys
  assert.equal(suggestEditionHeadliners(edition('f1', 'Zedd in the Park', { seriesKind: 'festival' }), [perf('Zedd')]), null);
  assert.equal(suggestEditionHeadliners(edition('f2', 'Zedd Fest', { format: 'festival' }), [perf('Zedd')]), null);
  assert.equal(suggestEditionHeadliners(edition('b1', 'Ophelia Pop-Up', { seriesBrand: 'Ophelia Records' }), [perf('Seven Lions')]), null);
  assert.equal(
    suggestEditionHeadliners(
      edition('t1', 'CTRL ESCAPE', { seriesKind: 'tour', seriesArtistKeys: ['john summit'] }),
      [perf('John Summit')],
    ),
    null,
  );
  assert.equal(suggestEditionHeadliners(edition('tr1', 'Radiohead Tribute Night'), [perf('Radiohead')]), null);
  assert.equal(suggestEditionHeadliners(edition('done', 'Martin Garrix', { artistKeys: ['martin garrix'] }), [perf('Martin Garrix')]), null);
});

test('previewHeadlinerFill and applyHeadlinerFill persist via headerOnly, leave personal events untouched, and undo cleanly', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stubsets-hf-'));
  try {
    const store = new FileLineupStore(path.join(dir, 'store.json'));
    await store.upsertEdition(
      edition('ed-garrix', 'Martin Garrix', {
        performances: [perf('Martin Garrix'), perf('Don Diablo', { billing: 'support' })],
      }),
    );
    await store.upsertEdition(
      edition('ed-fest', 'EDC Las Vegas', {
        seriesKind: 'festival',
        performances: [perf('Martin Garrix')],
      }),
    );
    // Personal unlinked event must never appear in Fill Headliners
    await store.putEvent({
      id: 'ev-personal',
      input: 'Zedd',
      name: 'Zedd',
      seen: [{ key: 'zedd', name: 'Zedd', from: 'you' }],
      companions: [],
      daysAttended: [],
      sources: {},
      details: { status: 'pending', candidates: [], notes: [] },
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
    });

    const preview = await previewHeadlinerFill(store);
    assert.deepEqual(preview.clean.map((i) => i.editionId), ['ed-garrix']);
    assert.deepEqual(preview.confirm, []);

    const applied = await applyHeadlinerFill(store, [{ editionId: 'ed-garrix', artistKeys: ['martin garrix'] }]);
    assert.equal(applied.applied, 1);
    assert.equal(applied.skipped, 0);
    assert.equal(applied.left, 0);
    assert.deepEqual((await store.getEdition('ed-garrix'))?.artistKeys, ['martin garrix']);

    // Undo via edition_changes restores undefined artistKeys
    const changes = await store.listEditionChanges('ed-garrix');
    assert.equal(changes.length, 1);
    const undo = await undoEditionChange(store, 'ed-garrix', changes[0].id, 'owner:1');
    assert.equal(undo.ok, true);
    assert.equal((await store.getEdition('ed-garrix'))?.artistKeys, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('applyHeadlinerFill respects Workers Free budget (headerOnly: true) and returns remaining items when budget runs low', async () => {
  const fake = fakeSupabase();
  const rows = Array.from({ length: 12 }, (_, i) => ({
    id: `ed-${i + 1}`,
    key: `ed-${i + 1}/2025`,
    year: 2025,
    name: `Artist ${i + 1}`,
    start_date: '2025-06-01',
    end_date: '2025-06-01',
    status: 'verified',
    updated_at: '2026-12-29T00:00:00.000Z',
    artist_keys: [],
  }));
  fake.seed('event_editions', rows);
  const store = new SupabaseLineupStore(fake.db);

  const items = rows.map((r, i) => ({ editionId: r.id, artistKeys: [`artist ${i + 1}`] }));
  // Tight budget (limit 14) forces chunked stop with left > 0 and zero touches to performances table
  const chunk1 = await inWorkerBudget(() => applyHeadlinerFill(store, items), 14);
  assert.ok(chunk1.value);
  assert.ok(chunk1.value.applied > 0);
  assert.ok(chunk1.value.left > 0, 'must stop before exhausting budget and return remaining items');
  assert.equal(chunk1.value.applied + chunk1.value.left, items.length);
  assert.equal(
    fake.calls.filter((c) => c.includes('performances')).length,
    0,
    'headerOnly: true apply must never read or write performances',
  );

  // Second chunk finishes remaining items cleanly
  const chunk2 = await inWorkerBudget(() => applyHeadlinerFill(store, chunk1.value!.remaining), 45);
  assert.equal(chunk2.value?.left, 0);
  assert.equal((chunk1.value.applied + (chunk2.value?.applied ?? 0)), items.length);
});
