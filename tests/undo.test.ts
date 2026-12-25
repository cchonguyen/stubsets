import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { newEvent } from '../src/server/events/service.ts';
import { undoActivity } from '../src/server/events/undo.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';

const NOW = new Date('2026-10-29T12:00:00Z');

async function freshStore() {
  return new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'undo-')));
}

test('undo puts an edited field back, and refuses when it changed again', async () => {
  const store = await freshStore();
  const e = newEvent('Blur at Roundhouse, Oct 5 2026', NOW);
  await store.putEvent(e);
  await store.putEvent({ ...e, venue: 'Brixton' });
  const edit = (await store.listActivity(50)).find((a) => a.action === 'update' && a.field === 'venue');
  assert.ok(edit, 'the venue edit is logged');

  assert.deepEqual(await undoActivity(store, edit.id), { ok: true });
  assert.equal((await store.getEvent(e.id))?.venue, 'Roundhouse');

  await store.putEvent({ ...e, venue: 'Electric Ballroom' });
  assert.deepEqual(await undoActivity(store, edit.id), { ok: false, reason: 'value-changed' }, 'a later change is not overwritten');
  assert.equal((await store.getEvent(e.id))?.venue, 'Electric Ballroom');
});

test('undo of an add moves the show to Recently deleted, and undo of a delete restores it', async () => {
  const store = await freshStore();
  const e = newEvent('Blur at Roundhouse, Oct 5 2026', NOW);
  await store.putEvent(e);
  const add = (await store.listActivity(50)).find((a) => a.action === 'create');
  assert.ok(add);
  assert.deepEqual(await undoActivity(store, add.id), { ok: true });
  assert.equal(await store.getEvent(e.id), null);
  assert.equal((await store.listDeletedEvents()).length, 1);

  await store.restoreEvent(e.id);
  await store.deleteEvent(e.id);
  const del = (await store.listActivity(50)).filter((a) => a.action === 'delete')[0];
  assert.deepEqual(await undoActivity(store, del.id), { ok: true });
  assert.ok(await store.getEvent(e.id));
});

test('undo inverts compact _delta: 1 seen edits without clobbering concurrent edits to untouched acts', async () => {
  const store = await freshStore();
  const a1 = { id: 's1', key: 'porter robinson', name: 'Porter Robinson', from: 'lineup' as const };
  const a2 = { id: 's2', key: 'madeon', name: 'Madeon', from: 'lineup' as const };
  const a3 = { id: 's3', key: 'zedd', name: 'Zedd', from: 'you' as const };
  const a4 = { id: 's4', key: 'flume', name: 'Flume', from: 'you' as const };

  const e = newEvent('Second Sky, Oct 5 2026', NOW);
  await store.putEvent({ ...e, seen: [a1, a2] });
  // Edit: remove a1, toggle favourite on a2, add a3
  await store.putEvent({ ...e, seen: [{ ...a2, favourite: true }, a3] });
  const edit = (await store.listActivity(50)).find((a) => a.action === 'update' && a.field === 'seen');
  assert.ok(edit, 'the seen edit is logged');

  // Unrelated act a4 added later must survive undo of the earlier delta!
  await store.putEvent({ ...e, seen: [{ ...a2, favourite: true }, a3, a4] });

  assert.deepEqual(await undoActivity(store, edit.id), { ok: true });
  const after = (await store.getEvent(e.id))?.seen ?? [];
  const byId = new Map(after.map((s) => [s.id, s]));
  assert.ok(byId.has('s1'), 'removed act a1 restored');
  assert.equal(byId.get('s2')?.favourite, undefined, 'favourite on a2 reverted');
  assert.ok(!byId.has('s3'), 'added act a3 removed');
  assert.ok(byId.has('s4'), 'untouched concurrent act a4 preserved');
});

test('undo still handles legacy full-array seen rows emitted by SQL canonical_*_artist_change RPCs', async () => {
  const store = await freshStore();
  const oldAct = { key: 'old name', name: 'Old Name', from: 'lineup' as const };
  const newAct = { key: 'new name', name: 'New Name', from: 'lineup' as const };
  const e = newEvent('Test Show, Oct 5 2026', NOW);
  await store.putEvent({ ...e, seen: [newAct] });

  // Inject a SQL-style full-array activity row directly into FileLineupStore state.
  const s = store as any;
  const state = await s.load();
  state.activity = state.activity ?? [];
  state.activity.unshift({
    id: 'sql-seen-1',
    eventId: e.id,
    action: 'update',
    field: 'seen',
    before: [oldAct],
    after: [newAct],
    sensitive: false,
    at: NOW.toISOString(),
  });
  await s.save(state);

  assert.deepEqual(await undoActivity(store, 'sql-seen-1'), { ok: true });
  assert.deepEqual((await store.getEvent(e.id))?.seen, [oldAct]);
});
