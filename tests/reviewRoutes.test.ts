import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { dispatch } from './helpers/testApp.ts';
import { canonReviewRouter } from '../src/server/canon/reviewRoutes.ts';
import { writeEdition } from '../src/server/canon/editions.ts';
import { editEditionFacts } from '../src/server/lineup/canonicalIngest.ts';
import { runAsMember } from '../src/server/auth/requestScope.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { Edition } from '../src/server/lineup/types.ts';

const ed = (id: string, over: Partial<Edition> = {}): Edition => ({
  id, key: `s/${id}`, seriesSlug: 's', year: 2026, name: `Fest ${id}`, venue: 'Old Park', status: 'provisional',
  updatedAt: '2026-01-01T00:00:00.000Z', performances: [], ...over,
});

async function setup(role: string | null = 'owner') {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'review-')));
  const app = express();
  app.use(express.json());
  app.use((_req, _res, next) => (role ? runAsMember({ role, uid: 'u1' } as any, store as any, next) : next()));
  app.use('/api', canonReviewRouter(store));
  const post = (url: string, body: unknown = {}) =>
    dispatch(app, { url: `/api${url}`, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } as any);
  const get = (url: string) => dispatch(app, { url: `/api${url}` });
  return { store, post, get };
}

test('members and signed-out callers are refused on every route', async () => {
  for (const role of ['member', null]) {
    const { post, get } = await setup(role);
    assert.equal((await get('/canon/review')).status, 403);
    for (const u of ['/canon/review/x/promote', '/canon/review/x/verify', '/canon/review/x/merge', '/canon/review/x/dismiss', '/canon/changes/x/undo']) {
      const r = await post(u);
      assert.equal(r.status, 403);
      assert.match(((await r.json()) as any).error, /Only the owner/);
    }
  }
});

test('list: newest first, filters, edition joined, no personal fields', async () => {
  const { store, get } = await setup();
  await store.upsertEdition(ed('e1'));
  const a = await store.addReviewItem({ kind: 'override', editionId: 'e1', eventId: 'ev1', payload: { field: 'venue', old: 'Old Park', new: 'New Park' } });
  await new Promise((r) => setTimeout(r, 5));
  const b = await store.addReviewItem({ kind: 'provisional', editionId: 'e1', payload: {} });
  const all = (await (await get('/canon/review')).json()) as any;
  assert.deepEqual(all.items.map((i: any) => i.id), [b.id, a.id]);
  assert.equal(all.items[0].edition.name, 'Fest e1');
  const only = (await (await get('/canon/review?kind=override')).json()) as any;
  assert.equal(only.items.length, 1);
  assert.equal((await get('/canon/review?kind=bogus')).status, 400);
  assert.doesNotMatch(JSON.stringify(all), /companions|notes|rating|price|attendance/);
});

test('promote applies the override through writeEdition and resolves; stale needs force', async () => {
  const { store, post } = await setup();
  await store.upsertEdition(ed('e1'));
  const it = await store.addReviewItem({ kind: 'override', editionId: 'e1', eventId: 'ev1', payload: { field: 'venue', old: 'Old Park', new: 'New Park' } });
  const r = await post(`/canon/review/${it.id}/promote`);
  assert.equal(r.status, 200);
  assert.equal((await store.getEdition('e1'))?.venue, 'New Park');
  const changes = await store.listEditionChanges('e1');
  assert.equal(changes[0].actor, 'owner');
  assert.equal(changes[0].reason, 'promoted from override');
  assert.equal((await store.listReviewItems({ status: 'promoted' })).length, 1);
  assert.equal((await post(`/canon/review/${it.id}/promote`)).status, 409);

  const stale = await store.addReviewItem({ kind: 'override', editionId: 'e1', eventId: 'ev2', payload: { field: 'venue', old: 'Old Park', new: 'Third Park' } });
  assert.equal((await post(`/canon/review/${stale.id}/promote`)).status, 409);
  assert.equal((await store.getEdition('e1'))?.venue, 'New Park');
  assert.equal((await post(`/canon/review/${stale.id}/promote`, { force: true })).status, 200);
  assert.equal((await store.getEdition('e1'))?.venue, 'Third Park');
});

test('promote applies a region override through writeEdition and returns region', async () => {
  const { store, post } = await setup();
  await store.upsertEdition(ed('e-reg', { city: 'Denver' }));
  const it = await store.addReviewItem({ kind: 'override', editionId: 'e-reg', eventId: 'ev-reg', payload: { field: 'region', old: null, new: 'CO' } });
  const r = await post(`/canon/review/${it.id}/promote`);
  assert.equal(r.status, 200);
  const body = (await r.json()) as any;
  assert.equal(body.edition.region, 'CO');
  assert.equal((await store.getEdition('e-reg'))?.region, 'CO');
  assert.equal((await store.listReviewItems({ status: 'promoted' })).length, 1);
});

test('promote closes an override the edition already holds, with no new change', async () => {
  const { store, post } = await setup();
  await store.upsertEdition({ ...ed('e1'), name: 'Comfort In Chaos Tour' });
  const it = await store.addReviewItem({ kind: 'override', editionId: 'e1', eventId: 'ev1', payload: { field: 'name', old: 'John Summit', new: 'Comfort In Chaos Tour' } });
  const r = await post(`/canon/review/${it.id}/promote`);
  assert.equal(r.status, 200);
  assert.equal(((await r.json()) as any).changeId, null);
  assert.equal((await store.listEditionChanges('e1')).length, 0);
  assert.equal((await store.listReviewItems({ status: 'promoted' })).length, 1);
  // A different value over a changed edition still needs a decision, and says what the edition holds now.
  const other = await store.addReviewItem({ kind: 'override', editionId: 'e1', eventId: 'ev2', payload: { field: 'name', old: 'John Summit', new: 'Comfort In Chaos' } });
  const stale = await post(`/canon/review/${other.id}/promote`);
  assert.equal(stale.status, 409);
  assert.match(((await stale.json()) as any).error, /now says "Comfort In Chaos Tour"/);
});

test('verify sets the edition to verified and promotes candidate acts; wrong kind and unknown id are 4xx', async () => {
  const { store, post } = await setup();
  await store.upsertEdition(
    ed('e1', {
      performances: [
        { artistKey: 'a1', name: 'Act One', days: [], stages: [], status: 'billed', confidence: 1, sources: [], verification: 'candidate' },
      ],
    }),
  );
  const prov = await store.addReviewItem({ kind: 'provisional', editionId: 'e1', payload: {} });
  const ov = await store.addReviewItem({ kind: 'override', editionId: 'e1', payload: { field: 'city', old: null, new: 'X' } });
  assert.equal((await post(`/canon/review/${ov.id}/verify`)).status, 400);
  assert.equal((await post('/canon/review/nope/verify')).status, 404);
  assert.equal((await post('/canon/review/bad id!/verify')).status, 400);
  assert.equal((await post(`/canon/review/${prov.id}/verify`)).status, 200);
  const updated = await store.getEdition('e1');
  assert.equal(updated?.status, 'verified');
  assert.equal(updated?.performances[0].verification, 'verified');
  assert.equal((await store.listEditionChanges('e1'))[0].reason, 'verified by owner');
});

test('merge keeps the verified edition by default, honours keep, rejects bad ids', async () => {
  const { store, post } = await setup();
  await store.upsertEdition(ed('a', { status: 'provisional' }));
  await store.upsertEdition(ed('b', { status: 'verified' }));
  const it = await store.addReviewItem({ kind: 'merge_suggestion', editionId: 'a', payload: { editionIds: ['a', 'b'] } });
  assert.equal((await post(`/canon/review/${it.id}/merge`, { keep: 'zzz' })).status, 400);
  const r = await post(`/canon/review/${it.id}/merge`);
  assert.equal(r.status, 200);
  const body = (await r.json()) as any;
  assert.equal(body.keep, 'b');
  assert.equal(body.drop, 'a');
  assert.equal(await store.getEdition('a'), null);
  assert.equal((await store.listReviewItems({ status: 'merged' })).length, 1);

  await store.upsertEdition(ed('c'));
  await store.upsertEdition(ed('d'));
  const it2 = await store.addReviewItem({ kind: 'merge_suggestion', editionId: 'c', payload: { editionIds: ['c', 'd'] } });
  const r2 = (await (await post(`/canon/review/${it2.id}/merge`, { keep: 'd' })).json()) as any;
  assert.equal(r2.keep, 'd');
  assert.equal(r2.drop, 'c');
});

test('dismiss closes any open item once', async () => {
  const { store, post } = await setup();
  const it = await store.addReviewItem({ kind: 'failed_lookup', payload: { reason: 'x' } });
  assert.equal((await post(`/canon/review/${it.id}/dismiss`)).status, 200);
  assert.equal((await store.listReviewItems({ status: 'dismissed' })).length, 1);
  assert.equal((await post(`/canon/review/${it.id}/dismiss`)).status, 409);
  assert.equal((await post('/canon/review/nope/dismiss')).status, 404);
});

test('undo wraps undoEditionChange: ok, already undone, stale, bad input', async () => {
  const { store, post } = await setup();
  await store.upsertEdition(ed('e1'));
  const first = await writeEdition(store, { edition: ed('e1', { venue: 'Second' }), actor: 'owner', reason: 't' });
  const second = await writeEdition(store, { edition: ed('e1', { venue: 'Third' }), actor: 'owner', reason: 't' });
  assert.equal((await post(`/canon/changes/${first.change!.id}/undo`)).status, 400);
  assert.equal((await post(`/canon/changes/${first.change!.id}/undo`, { editionId: 'e1' })).status, 409); // stale
  assert.equal((await post(`/canon/changes/${second.change!.id}/undo`, { editionId: 'e1' })).status, 200);
  assert.equal((await store.getEdition('e1'))?.venue, 'Second');
  assert.equal((await post(`/canon/changes/${second.change!.id}/undo`, { editionId: 'e1' })).status, 409);
  assert.equal((await post('/canon/changes/nope/undo', { editionId: 'e1' })).status, 404);
});

test('owner edit of an edition title or venue adds a formatting row with no personal fields', async () => {
  const { store } = await setup();
  await store.upsertEdition(ed('e1', { city: 'Austin' }));
  await editEditionFacts(store, 'e1', { name: 'Fest E1 Fixed', venue: 'New Park', city: 'Austin' } as any);
  const rows = await store.listReviewItems({ kind: 'formatting' });
  assert.deepEqual(rows.map((r) => r.payload).sort((x: any, y: any) => x.field.localeCompare(y.field)), [
    { field: 'name', old: 'Fest e1', new: 'Fest E1 Fixed', editionId: 'e1' },
    { field: 'venue', old: 'Old Park', new: 'New Park', editionId: 'e1' },
  ]);
});

test('traces: owner only, newest first, limit clamped, missing table reported', async () => {
  const member = await setup('member');
  assert.equal((await member.get('/canon/traces')).status, 403);
  const { store, get } = await setup();
  for (let i = 0; i < 3; i++) {
    await store.addIngestTrace({ id: `t${i}`, trigger: 'save', eventId: null, editionId: null, jobId: null, steps: [], subrequests: i, aiCostMicros: null, createdAt: `2026-01-0${i + 1}T00:00:00.000Z` });
  }
  const r = (await (await get('/canon/traces?limit=2')).json()) as any;
  assert.deepEqual(r.traces.map((t: any) => t.id), ['t2', 't1']);
  assert.equal(r.tableMissing, false);
  assert.equal(((await (await get('/canon/traces?limit=0')).json()) as any).traces.length, 1);
  assert.equal(((await (await get('/canon/traces?limit=999')).json()) as any).traces.length, 3);
  (store as any).listIngestTraces = async () => { throw new Error('listIngestTraces (apply 0043_ingest_traces.sql)'); };
  const m = (await (await get('/canon/traces')).json()) as any;
  assert.deepEqual([m.traces.length, m.tableMissing], [0, true]);
});
