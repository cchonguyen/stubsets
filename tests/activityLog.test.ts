import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkUndo, describeEntry, diffEvent, isSensitiveField, type ActivityEntry } from '../src/server/events/activityLog.ts';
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
