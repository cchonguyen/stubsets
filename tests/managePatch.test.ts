import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ManageData } from '../src/components/ManageView.tsx';
import { canPatchManageData, computeDuplicates, patchManageData, patchManageHistory } from '../src/services/managePatch.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { Entity, HistoryEntry } from '../src/server/entities/types.ts';
import {
  addAlias,
  addLink,
  createEntity,
  removeAlias,
  removeLink,
  renameEntity,
  undoEntry,
  updateAttrs,
  updatePerson,
} from '../src/server/entities/manage.ts';

const mkEntity = (id: string, kind: Entity['kind'], name: string, overrides: Partial<Entity> = {}): Entity => ({
  id,
  kind,
  name,
  nameNormalized: name.toLowerCase(),
  attrs: {},
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});

test('patchManageData and patchManageHistory apply and undo single-record edits without a refetch', () => {
  const v1 = mkEntity('v1', 'venue', 'The Forum');
  const v2 = mkEntity('v2', 'venue', 'Shrine Expo Hall');
  const p1 = mkEntity('p1', 'place', 'Inglewood', { attrs: { city: 'Inglewood', region: 'CA' } });
  const l1 = mkEntity('l1', 'label', 'Indoor', { attrs: { group: 'Setting' } });

  const initial: ManageData = {
    entities: [v1, v2, p1, l1],
    aliases: [{ entityId: 'v2', kind: 'venue', aliasNormalized: 'shrine' }],
    links: [{ fromId: 'v2', toId: 'p1', role: 'in', createdAt: '2026-01-01T00:00:00Z' }],
    duplicates: [],
  };

  // 1. Details edit updates only the target entity and leaves unrelated aliases/links intact.
  const v1Updated = { ...v1, attrs: { note: 'Great sound' }, updatedAt: '2026-01-02T00:00:00Z' };
  const detailsEntry: HistoryEntry = {
    id: 'h-details',
    operation: 'details',
    summary: 'Updated The Forum\'s details',
    sourceEntityId: 'v1',
    entities: { before: [v1], after: [v1Updated] },
    touched: ['v1'],
    aliases: { before: [], after: [] },
    links: { before: [], after: [] },
    events: [],
    createdAt: '2026-01-02T00:00:00Z',
  };
  const afterDetails = patchManageData(initial, detailsEntry, 'apply');
  assert.equal(afterDetails.entities.find((e) => e.id === 'v1')?.attrs.note, 'Great sound');
  assert.equal(afterDetails.aliases.length, 1);
  assert.equal(afterDetails.links.length, 1);
  assert.strictEqual(afterDetails.duplicates, initial.duplicates);

  const hist1 = patchManageHistory([], detailsEntry, 'apply');
  assert.deepEqual(hist1?.map((h) => h.id), ['h-details']);

  // 2. Alias add replaces only v1's aliases and preserves v2's alias.
  const aliasEntry: HistoryEntry = {
    id: 'h-alias',
    operation: 'alias-add',
    summary: 'Added AKA "Kia Forum" to "The Forum"',
    sourceEntityId: 'v1',
    entities: { before: [v1Updated], after: [{ ...v1Updated, updatedAt: '2026-01-03T00:00:00Z' }] },
    touched: ['v1'],
    aliases: { before: [], after: [{ entityId: 'v1', kind: 'venue', aliasNormalized: 'kia forum' }] },
    links: { before: [], after: [] },
    events: [],
    createdAt: '2026-01-03T00:00:00Z',
  };
  const afterAlias = patchManageData(afterDetails, aliasEntry, 'apply');
  assert.equal(afterAlias.aliases.length, 2);
  assert.ok(afterAlias.aliases.some((a) => a.entityId === 'v1' && a.aliasNormalized === 'kia forum'));
  assert.ok(afterAlias.aliases.some((a) => a.entityId === 'v2' && a.aliasNormalized === 'shrine'));

  // Undo alias add reverts v1's aliases and marks history entry undone.
  const undoneAliasEntry: HistoryEntry = { ...aliasEntry, undoneAt: '2026-01-04T00:00:00Z' };
  const afterUndoAlias = patchManageData(afterAlias, undoneAliasEntry, 'undo');
  assert.deepEqual(afterUndoAlias.aliases, initial.aliases);
  const hist2 = patchManageHistory(patchManageHistory(hist1, aliasEntry, 'apply'), undoneAliasEntry, 'undo');
  assert.equal(hist2?.find((h) => h.id === 'h-alias')?.undoneAt, '2026-01-04T00:00:00Z');

  // 3. Create appends new entity and recomputes duplicates when look-alike exists.
  const vDup = mkEntity('v3', 'venue', 'Forum');
  const createEntry: HistoryEntry = {
    id: 'h-create',
    operation: 'create',
    summary: 'Added venue "Forum"',
    sourceEntityId: 'v3',
    entities: { before: [], after: [vDup] },
    touched: ['v3'],
    aliases: { before: [], after: [] },
    links: { before: [], after: [] },
    events: [],
    createdAt: '2026-01-05T00:00:00Z',
  };
  const afterCreate = patchManageData(afterUndoAlias, createEntry, 'apply');
  assert.equal(afterCreate.entities.length, 5);
  assert.deepEqual(afterCreate.duplicates, [['v1', 'v3']]);
  assert.deepEqual(computeDuplicates(afterCreate.entities), [['v1', 'v3']]);

  // 4. Synthetic vault-only entries (empty id) and canonical entries fall back to reload.
  assert.equal(canPatchManageData(detailsEntry), true);
  assert.equal(canPatchManageData({ ...detailsEntry, id: '' }), false);
  assert.equal(canPatchManageData({ ...detailsEntry, canonical: { key: 'x', artists: { before: [], after: [] }, performances: { before: [], after: [] }, aliases: { before: [], after: [] } } }), false);
});

test('entities/manage.ts single-record mutations skip listEvents and getAliases', async () => {
  const base = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'cb-manage-egress-')));
  let listEventsCalls = 0;
  let getAliasesCalls = 0;
  let listLinksCalls = 0;
  let getEventCalls = 0;

  const store = new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'listEvents') {
        return (...args: Parameters<FileLineupStore['listEvents']>) => {
          listEventsCalls += 1;
          return target.listEvents(...args);
        };
      }
      if (prop === 'getAliases') {
        return (...args: Parameters<FileLineupStore['getAliases']>) => {
          getAliasesCalls += 1;
          return target.getAliases(...args);
        };
      }
      if (prop === 'listEntityLinks') {
        return (...args: Parameters<FileLineupStore['listEntityLinks']>) => {
          listLinksCalls += 1;
          return target.listEntityLinks(...args);
        };
      }
      if (prop === 'getEvent') {
        return (...args: Parameters<FileLineupStore['getEvent']>) => {
          getEventCalls += 1;
          return target.getEvent(...args);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  // Seed entities directly.
  const venue = mkEntity('v1', 'venue', 'The Shrine');
  const person = mkEntity('p1', 'person', 'Alex', { attrs: { first: 'Alex' } });
  const label = mkEntity('l1', 'label', 'Indoor', { attrs: { group: 'Setting' } });
  await base.addEntities([venue, person, label]);

  // createEntity skips listEvents, getAliases, and listEntityLinks.
  await createEntity(store, 'organization', 'Goldenvoice');
  assert.equal(listEventsCalls, 0);
  assert.equal(getAliasesCalls, 0);
  assert.equal(listLinksCalls, 0);

  // updateAttrs skips listEvents and getAliases.
  const attrsEntry = await updateAttrs(store, 'v1', { note: 'Great balconies' });
  assert.equal(listEventsCalls, 0);
  assert.equal(getAliasesCalls, 0);

  // addAlias / removeAlias skip listEvents and getAliases.
  await addAlias(store, 'v1', 'Shrine Auditorium');
  await removeAlias(store, 'v1', 'Shrine Auditorium');
  assert.equal(listEventsCalls, 0);
  assert.equal(getAliasesCalls, 0);

  // addLink (non-'in' role) and removeLink skip listEvents and getAliases.
  await addLink(store, 'v1', 'l1', 'has_label');
  await removeLink(store, 'v1', 'l1', 'has_label');
  assert.equal(listEventsCalls, 0);
  assert.equal(getAliasesCalls, 0);

  // updatePerson note-only skips listEvents and getAliases.
  await updatePerson(store, 'p1', { first: 'Alex', note: 'Met at Coachella' });
  assert.equal(listEventsCalls, 0);
  assert.equal(getAliasesCalls, 0);

  // undoEntry with 0 event changes skips listEvents and getAliases.
  await undoEntry(store, attrsEntry.id);
  assert.equal(listEventsCalls, 0);
  assert.equal(getAliasesCalls, 0);

  // Rename with 1 event: undoEntry uses targeted getEvent instead of full listEvents.
  const ev = {
    id: 'e1',
    name: 'Show at The Shrine',
    captured: { name: 'Show at The Shrine', venue: 'The Shrine' },
    input: 'Show at The Shrine',
    venue: 'The Shrine',
    companions: [],
    seen: [],
    details: { status: 'none' as const, candidates: [], notes: [] },
    daysAttended: [],
    sources: {},
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  await base.putEvent(ev);
  const renameEntry = await renameEntity(store, 'v1', 'Shrine Expo Hall');
  assert.equal(renameEntry.events.length, 1);
  listEventsCalls = 0;
  getAliasesCalls = 0;
  getEventCalls = 0;

  const undone = await undoEntry(store, renameEntry.id);
  assert.equal(undone.restored, 1);
  assert.equal(listEventsCalls, 0);
  assert.equal(getAliasesCalls, 0);
  assert.equal(getEventCalls, 1);
});
