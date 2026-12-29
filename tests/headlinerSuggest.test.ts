import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { undoEditionChange } from '../src/server/canon/editions.ts';
import { editEditionFacts, parseEditionFacts } from '../src/server/lineup/canonicalIngest.ts';
import { confirmLookup } from '../src/server/lineup/learning.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { Edition, LookupJob } from '../src/server/lineup/types.ts';
import { suggestEditionHeadlinersClient } from '../src/services/headlinerSuggest.ts';

test('suggestEditionHeadlinersClient returns 1-tap clean matches and rejects festivals, brands, tours, tribute nights, and ambiguous bills', () => {
  // Clean: support-only bill matching title
  const zedd = suggestEditionHeadlinersClient(
    { name: 'Zedd Pride Weekend Block Party', startDate: '2026-06-28', endDate: '2026-06-28' },
    [
      { name: 'Zedd', billing: null },
      { name: 'Joel Corry', billing: 'support' },
    ],
  );
  assert.deepEqual(zedd?.artistKeys, ['zedd']);
  assert.deepEqual(zedd?.artistNames, ['Zedd']);

  // Clean: 0-act Stage-1 edition matching cached canonical artist list
  const stage1 = suggestEditionHeadlinersClient(
    { name: 'Martin Garrix' },
    [],
    [{ key: 'martin garrix', name: 'Martin Garrix' }],
  );
  assert.deepEqual(stage1?.artistKeys, ['martin garrix']);

  // Negative: ambiguous support-only mismatch or multi-act title -> null (no 1-tap auto-check)
  assert.equal(
    suggestEditionHeadlinersClient(
      { name: 'Summer Warehouse Party' },
      [
        { name: 'Zedd', billing: null },
        { name: 'Joel Corry', billing: 'support' },
      ],
    ),
    null,
  );
  assert.equal(
    suggestEditionHeadlinersClient(
      { name: 'Porter Robinson and Madeon Live' },
      [{ name: 'Porter Robinson' }, { name: 'Madeon' }],
    ),
    null,
  );

  // Negative: festival, brand-precedence, tour with seriesArtistKeys, tribute night, already linked
  assert.equal(suggestEditionHeadlinersClient({ name: 'Zedd in the Park', seriesKind: 'festival' }, [{ name: 'Zedd' }]), null);
  assert.equal(suggestEditionHeadlinersClient({ name: 'Zedd Fest', format: 'festival' }, [{ name: 'Zedd' }]), null);
  assert.equal(suggestEditionHeadlinersClient({ name: 'Ophelia Pop-Up', seriesBrand: 'Ophelia Records' }, [{ name: 'Seven Lions' }]), null);
  assert.equal(
    suggestEditionHeadlinersClient(
      { name: 'CTRL ESCAPE', seriesKind: 'tour', seriesArtistKeys: ['john summit'] },
      [{ name: 'John Summit' }],
    ),
    null,
  );
  assert.equal(suggestEditionHeadlinersClient({ name: 'Emo Nite featuring Zedd' }, [{ name: 'Zedd' }]), null);
  assert.equal(suggestEditionHeadlinersClient({ name: 'Zedd', artistKeys: ['zedd'] }, [{ name: 'Zedd' }]), null);
});

test('parseEditionFacts and editEditionFacts persist, clear, and undo edition.artistKeys', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stubsets-ed-facts-'));
  try {
    const store = new FileLineupStore(path.join(dir, 'store.json'));
    const ed: Edition = {
      id: 'ed1',
      key: 'zedd/2018',
      year: 2018,
      name: 'Vegas Residency',
      startDate: '2018-04-28',
      status: 'verified',
      performances: [],
      updatedAt: '2026-12-29T00:00:00.000Z',
    };
    await store.upsertEdition(ed);

    const parsed = parseEditionFacts({
      name: 'Vegas Residency',
      startDate: '2018-04-28',
      endDate: null,
      venue: 'OMNIA',
      city: 'Las Vegas',
      artistKeys: [' Zedd ', 'zedd'],
      sourceNote: 'Owner confirmed residency headliner',
    });
    assert.deepEqual(parsed.artistKeys, ['zedd']);

    const saved = await editEditionFacts(store, 'ed1', parsed);
    assert.deepEqual(saved.artistKeys, ['zedd']);

    const changes = await store.listEditionChanges('ed1');
    assert.equal(changes.length, 1);
    const undo = await undoEditionChange(store, 'ed1', changes[0].id, 'owner:1');
    assert.equal(undo.ok, true);
    assert.equal((await store.getEdition('ed1'))?.artistKeys, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('confirmLookup writes owner-confirmed artistKeys on standalone concerts and ignores them on festivals', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stubsets-confirm-ak-'));
  try {
    const store = new FileLineupStore(path.join(dir, 'store.json'));
    const job = {
      id: 'job-1',
      kind: 'lineup',
      editionKey: 'martin-garrix/2025',
      input: { eventName: 'Martin Garrix', year: 2025, startDate: '2025-06-28' },
      status: 'needs_review',
      stage: 'done',
      attempts: 0,
      pendingExtraction: [],
      sourceResults: [],
      log: [],
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
      candidate: {
        editionKey: 'martin-garrix/2025',
        cached: false,
        facts: { name: 'Martin Garrix', startDate: '2025-06-28', sources: {} },
        performers: [
          {
            key: 'martin garrix',
            name: 'Martin Garrix',
            status: 'billed',
            days: [],
            stages: [],
            confidence: 1,
            flagged: false,
            missingFrom: [],
            sources: [{ sourceType: 'promoter', sourceUrl: 'https://example.test/mg', quotedSpan: 'Martin Garrix', evidence: 'billed', extractor: 'test' }],
          },
        ],
        droppedCount: 0,
      },
    } as unknown as LookupJob;
    await store.createJob(job);

    const res = await confirmLookup(store, job, {
      performers: [{ name: 'Martin Garrix', accepted: true, seen: true, days: [], stages: [] }],
      artistKeys: ['Martin Garrix'],
    });
    assert.deepEqual((await store.getEdition(res.edition.id))?.artistKeys, ['martin garrix']);

    // Festival edition ignores requested artistKeys
    await store.upsertSeries({ slug: 'edc', name: 'EDC Las Vegas', kind: 'festival' });
    await store.upsertEdition({
      id: 'ed-fest',
      key: 'edc/2025',
      seriesSlug: 'edc',
      seriesKind: 'festival',
      year: 2025,
      name: 'EDC Las Vegas',
      status: 'verified',
      performances: [],
      updatedAt: '2026-12-29T00:00:00.000Z',
    });
    const festJob: LookupJob = {
      ...job,
      id: 'job-fest',
      editionKey: 'edc/2025',
      editionId: 'ed-fest',
      input: { eventName: 'EDC Las Vegas', year: 2025 },
    };
    await store.createJob(festJob);
    const festRes = await confirmLookup(store, festJob, {
      performers: [{ name: 'Martin Garrix', accepted: true, seen: true, days: [], stages: [] }],
      artistKeys: ['Martin Garrix'],
    });
    assert.equal((await store.getEdition(festRes.edition.id))?.artistKeys, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
