import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkUndo, describeEntry, diffEvent, isSeenDelta, isSensitiveField, type ActivityEntry } from '../src/server/events/activityLog.ts';
import type { LoggedEvent } from '../src/server/events/types.ts';

const base: ActivityEntry = {
  id: 'a1',
  eventId: 'e1',
  action: 'update',
  field: 'venue',
  before: 'Old Hall',
  after: 'New Hall',
  sensitive: false,
  at: '2026-10-29T10:00:00Z',
};

test('undo writes back when the field still holds the logged value', () => {
  assert.deepEqual(checkUndo(base, 'New Hall', false), { ok: true });
});

test('undo is refused when the field changed after the logged write', () => {
  assert.deepEqual(checkUndo(base, 'Someone else changed it', false), { ok: false, reason: 'value-changed' });
});

test('undo of a sensitive field is refused while the vault is locked', () => {
  const notes: ActivityEntry = { ...base, field: 'notes', sensitive: true, after: 'ciphertext-2' };
  assert.deepEqual(checkUndo(notes, 'ciphertext-2', true), { ok: false, reason: 'vault-locked' });
});

test('undo of a sensitive field works once the vault is unlocked', () => {
  const notes: ActivityEntry = { ...base, field: 'notes', sensitive: true, after: 'ciphertext-2' };
  assert.deepEqual(checkUndo(notes, 'ciphertext-2', false), { ok: true });
});

test('a missing value is compared as null', () => {
  const cleared: ActivityEntry = { ...base, after: null };
  assert.deepEqual(checkUndo(cleared, undefined, false), { ok: true });
});

test('sensitive rows describe the change without its text', () => {
  const notes: ActivityEntry = { ...base, field: 'notes', sensitive: true, before: 'secret diary', after: 'secret diary 2' };
  const line = describeEntry(notes, 'Blur at Roundhouse');
  assert.equal(line, 'You updated the notes of Blur at Roundhouse');
  assert.ok(!line.includes('secret'));
});

test('companions are described without names', () => {
  const companions: ActivityEntry = { ...base, field: 'companions', sensitive: true, after: 'ciphertext' };
  assert.equal(describeEntry(companions, 'Blur'), 'You updated who you went with at Blur');
});

test('ordinary field changes name the field', () => {
  assert.equal(describeEntry(base, 'Blur'), 'You changed venue of Blur');
});

test('delete and restore have their own wording', () => {
  assert.equal(describeEntry({ ...base, action: 'delete', field: null }, 'Blur'), 'You deleted Blur');
  assert.equal(describeEntry({ ...base, action: 'restore', field: null }, 'Blur'), 'You restored Blur');
});

test('only notes and companions count as sensitive fields', () => {
  assert.equal(isSensitiveField('notes'), true);
  assert.equal(isSensitiveField('companions'), true);
  assert.equal(isSensitiveField('venue'), false);
});

test('a sensitive row with no stored text cannot be undone once the vault is open', () => {
  const notes: ActivityEntry = { ...base, field: 'notes', sensitive: true, before: null, after: null };
  assert.deepEqual(checkUndo(notes, null, false), { ok: false, reason: 'not-undoable' });
  assert.deepEqual(checkUndo(notes, null, true), { ok: false, reason: 'vault-locked' });
});

test('diffEvent keeps notes ciphertext for undo and blanks plaintext notes and companions', () => {
  const isCipher = (v: unknown) => typeof v === 'string' && v.startsWith('v1:');
  const before = { id: 'e1', name: 'Blur', notes: 'v1:old:old', companions: ['Sam'] } as unknown as LoggedEvent;
  const after = { id: 'e1', name: 'Blur', notes: 'v1:new:new', companions: ['Sam', 'Ana'] } as unknown as LoggedEvent;
  const rows = diffEvent(before, after, isCipher);
  const notesRow = rows.find((r) => r.field === 'notes');
  assert.deepEqual([notesRow?.before, notesRow?.after], ['v1:old:old', 'v1:new:new']);
  const companionRow = rows.find((r) => r.field === 'companions');
  assert.deepEqual([companionRow?.before, companionRow?.after], [null, null]);

  const plain = { id: 'e1', name: 'Blur', notes: 'my plain note' } as unknown as LoggedEvent;
  const plainRows = diffEvent({ id: 'e1', name: 'Blur' } as unknown as LoggedEvent, plain, isCipher);
  assert.deepEqual([plainRows[0].before, plainRows[0].after], [null, null]);
});

test('FileStore.listActivityPage paginates, filters by action/field/event, and sorts asc/desc', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { FileLineupStore } = await import('../src/server/lineup/store/fileStore.ts');

  const dir = mkdtempSync(join(tmpdir(), 'activity-page-'));
  try {
    const store = new FileLineupStore(join(dir, 'store.json'));
    const mk = (id: string, name: string, venue?: string): LoggedEvent => ({
      id,
      input: name,
      name,
      venue,
      sources: {},
      details: { status: 'resolved', candidates: [], notes: [] },
      seen: [],
      daysAttended: [],
      companions: [],
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    });

    await store.putEvent(mk('e1', 'Dreamstate', 'Queen Mary'));
    await store.putEvent(mk('e2', 'VELD', 'Downsview'));
    await store.putEvent(mk('e1', 'Dreamstate', 'NOS Events Center'));
    await store.deleteEvent('e2');

    // Total entries: create e1, create e2, update e1.venue, delete e2 = 4
    const p1 = await store.listActivityPage({ limit: 2, offset: 0, sort: 'desc' });
    assert.equal(p1.total, 4);
    assert.equal(p1.hasMore, true);
    assert.equal(p1.activity.length, 2);
    assert.equal(p1.activity[0].action, 'delete');

    const p2 = await store.listActivityPage({ limit: 2, offset: 2, sort: 'desc' });
    assert.equal(p2.total, 4);
    assert.equal(p2.hasMore, false);
    assert.equal(p2.activity.length, 2);

    // Ascending order puts oldest create first
    const asc = await store.listActivityPage({ limit: 10, offset: 0, sort: 'asc' });
    assert.equal(asc.activity[0].action, 'create');
    assert.equal(asc.activity[0].eventId, 'e1');

    // Filter by action
    const updates = await store.listActivityPage({ limit: 10, action: 'update' });
    assert.equal(updates.total, 1);
    assert.equal(updates.activity[0].field, 'venue');

    // Filter by fieldQuery or eventIds
    const byField = await store.listActivityPage({ limit: 10, fieldQuery: 'ven' });
    assert.equal(byField.total, 1);
    const byEvent = await store.listActivityPage({ limit: 10, eventIds: ['e2'] });
    assert.equal(byEvent.total, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('diffEvent ignores derived/system fields (details, sources, refs, weather, lineupJobId) and never logs refs.companionIds', () => {
  const before = {
    id: 'e1',
    name: 'Blur',
    details: { status: 'pending', candidates: [], notes: [] },
    sources: {},
    refs: { venueId: 'v1', placeId: null, seriesId: null, companionIds: ['person-1'] },
    weather: undefined,
    lineupJobId: undefined,
  } as unknown as LoggedEvent;
  const after = {
    id: 'e1',
    name: 'Blur',
    details: { status: 'matched', candidates: [{ id: 'c1' }], notes: ['found'] },
    sources: { venue: { sourceType: 'ticketmaster', sourceUrl: 'https://tm.example' } },
    refs: { venueId: 'v1', placeId: 'p1', seriesId: null, companionIds: ['person-1', 'person-2'] },
    weather: { high: 72 },
    lineupJobId: 'job-1',
  } as unknown as LoggedEvent;
  assert.deepEqual(diffEvent(before, after), []);
});

test('diffEvent emits compact symmetric _delta: 1 payloads for seen edits and ignores pure reordering', () => {
  const actA = { id: 'a1', key: 'porter robinson', name: 'Porter Robinson', from: 'lineup' as const };
  const actB = { id: 'a2', key: 'madeon', name: 'Madeon', from: 'lineup' as const, favourite: false };
  const actC = { id: 'a3', key: 'zedd', name: 'Zedd', from: 'you' as const };

  // Reorder only -> no log row
  const before = { id: 'e1', name: 'Fest', seen: [actA, actB] } as unknown as LoggedEvent;
  const reordered = { id: 'e1', name: 'Fest', seen: [actB, actA] } as unknown as LoggedEvent;
  assert.deepEqual(diffEvent(before, reordered), []);

  // Add C, remove A, toggle favourite on B
  const after = { id: 'e1', name: 'Fest', seen: [{ ...actB, favourite: true }, actC] } as unknown as LoggedEvent;
  const drafts = diffEvent(before, after);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].field, 'seen');
  assert.ok(isSeenDelta(drafts[0].before));
  assert.ok(isSeenDelta(drafts[0].after));
  assert.deepEqual(drafts[0].before, {
    _delta: 1,
    items: [actA],
    patched: [{ match: 'id:a2', fields: { favourite: false } }],
  });
  assert.deepEqual(drafts[0].after, {
    _delta: 1,
    items: [actC],
    patched: [{ match: 'id:a2', fields: { favourite: true } }],
  });

  // checkUndo allows non-conflicting concurrent edit to an untouched act D
  const actD = { id: 'a4', key: 'flume', name: 'Flume', from: 'you' as const };
  const entry: ActivityEntry = { id: 'log1', ...drafts[0], at: '2026-12-25T00:00:00Z' };
  assert.deepEqual(checkUndo(entry, [...after.seen, actD], false), { ok: true });

  // checkUndo rejects conflicting edit to the same patched act B
  assert.deepEqual(checkUndo(entry, [{ ...actB, favourite: false }, actC], false), { ok: false, reason: 'value-changed' });

  // Legacy / SQL full-array seen rows (canonical_apply_artist_change) still validate exact equality
  const fullEntry: ActivityEntry = {
    id: 'log2',
    eventId: 'e1',
    action: 'update',
    field: 'seen',
    before: [actA],
    after: [actB],
    sensitive: false,
    at: '2026-12-25T00:00:00Z',
  };
  assert.deepEqual(checkUndo(fullEntry, [actB], false), { ok: true });
  assert.deepEqual(checkUndo(fullEntry, [actB, actC], false), { ok: false, reason: 'value-changed' });
});
