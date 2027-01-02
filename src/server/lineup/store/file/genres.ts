import type { ArtistGenres, GenreChange } from '../../../events/genres';
import type { GenreVocabChange, GenreVocabulary, VocabGenre } from '../../../events/genreTypes';
import { ArtistOrbitError, checkOrbitActor, normalizeArtistOrbits, type ArtistOrbit, type ArtistOrbitChange, type ArtistOrbitMeta } from '../../../events/artistOrbits';
import type { GenreChangeQuery, GenreVocabChangeQuery, GenreVocabWriteMeta, GenreVocabWriteRow, GenreWriteMeta, GenreWriteRow } from '../types';
import { stableJson } from './entities';
import { clone, FileRepoBase, has, lookup } from './shared';

// Orbit images (0064) by id, in id order. ids null: every orbit. Only the orbits that exist.
function orbitImagesOf(orbits: Record<string, ArtistOrbit>, ids: string[] | null): ArtistOrbit[] {
  const want = ids === null ? Object.keys(orbits) : [...new Set(ids)];
  return want.filter((id) => orbits[id]).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((id) => clone(orbits[id]));
}

const VOCAB_OPERATIONS = new Set<string>(['rename', 'alias-add', 'alias-remove', 'merge', 'parent', 'umbrella-add', 'umbrella-remove', 'spelling', 'create', 'undo',
  'taxonomy-import', 'relations-import', 'relation-add', 'relation-remove', 'relation-weight', 'family']);

// The taxonomy fields a stored genre keeps: a level other than 'genre', its primary parent, tier and links.
function taxonomyOf(g: Partial<VocabGenre>): Partial<Pick<VocabGenre, 'level' | 'primaryParent' | 'tier' | 'relations'>> {
  return {
    ...(g.level && g.level !== 'genre' ? { level: g.level } : {}),
    ...(g.primaryParent ? { primaryParent: g.primaryParent } : {}),
    ...(g.tier ? { tier: g.tier } : {}),
    ...(g.relations?.length ? { relations: relationsOf(g) } : {}),
  };
}

// Outgoing links as genre_relations lists them: by target, then type.
function relationsOf(g: Partial<VocabGenre>): NonNullable<VocabGenre['relations']> {
  return (g.relations ?? [])
    .map((r) => ({ target: r.target, type: r.type, weight: r.weight, origin: r.origin }))
    .sort((a, b) => (a.target < b.target ? -1 : a.target > b.target ? 1 : a.type < b.type ? -1 : a.type > b.type ? 1 : 0));
}

// genre_vocabulary_images (0060): the given genres as they are now, ordered by key; a key with no genre is left out.
// forLog: log images always carry level and relations, as genre_vocabulary_images does, so an
// undo replaces the taxonomy instead of keeping what is there now.
function vocabImages(vocab: Record<string, VocabGenre>, keys: string[], forLog = false): VocabGenre[] {
  return [...new Set(keys)]
    .filter((k) => has(vocab, k))
    .sort()
    .map((k) => {
      const g = vocab[k];
      return {
        key: g.key,
        name: g.name,
        ...(g.parent ? { parent: g.parent } : {}),
        ...taxonomyOf(g),
        ...(forLog ? { level: g.level ?? 'genre', relations: relationsOf(g) } : {}),
        aliases: [...g.aliases].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map((a) => ({ key: a.key, alias: a.alias })),
        umbrellas: [...g.umbrellas].sort(),
      };
    });
}

export class FileGenresRepo extends FileRepoBase {
  // A member's own genres (user_artist_genres): only ones they set themselves.
  async memberGenres(uid: string): Promise<Record<string, ArtistGenres>> {
    const state = await this.load();
    state.userGenres ??= {};
    return (state.userGenres[uid] ??= {});
  }

  async saveMemberGenres(): Promise<void> {
    await this.save();
  }

  async listArtistGenres() {
    return clone(Object.values((await this.load()).artistGenres ?? {}));
  }

  async listArtistGenresByKeys(keys: string[]) {
    const want = new Set(keys);
    if (!want.size) return [];
    return clone(Object.values((await this.load()).artistGenres ?? {}).filter((r) => want.has(r.key)));
  }

  async putArtistGenres(rows: ArtistGenres[]) {
    const state = await this.load();
    state.artistGenres ??= {};
    for (const r of rows) state.artistGenres[`${r.source}|${r.key}`] = clone(r);
    await this.save();
  }

  async deleteArtistGenres(key: string, source: ArtistGenres['source']) {
    const state = await this.load();
    if (state.artistGenres) delete state.artistGenres[`${source}|${key}`];
    await this.save();
  }

  // artist_genres_write (0059): upsert or delete each row and log it, all or nothing.
  async writeArtistGenres(rows: GenreWriteRow[], meta: GenreWriteMeta): Promise<GenreChange[]> {
    const state = await this.load();
    const changes: GenreChange[] = [];
    await this.mutateCanonical(state, () => {
      state.artistGenres ??= {};
      state.genreChanges ??= [];
      for (const r of rows) {
        const id = `${r.source}|${r.key}`;
        const before = lookup(state.artistGenres, id) ?? null;
        const after = r.row ? { ...clone(r.row), key: r.key, source: r.source } : null;
        if (after) state.artistGenres[id] = after;
        else delete state.artistGenres[id];
        const bare = (g: ArtistGenres | null) => (g ? stableJson({ ...g, checkedAt: null }) : null);
        if (bare(before) === bare(after)) continue;
        const change: GenreChange = {
          id: crypto.randomUUID(),
          key: r.key,
          source: r.source,
          at: new Date().toISOString(),
          actor: meta.actor,
          reason: meta.reason,
          ...(meta.batchId ? { batchId: meta.batchId } : {}),
          before: before && clone(before),
          after: after && clone(after),
        };
        state.genreChanges.push(change);
        changes.push(clone(change));
      }
    });
    return changes;
  }

  async listGenreChanges(q: GenreChangeQuery): Promise<GenreChange[]> {
    const newest = [...((await this.load()).genreChanges ?? [])].reverse();
    let batchId = q.batchId;
    if (q.latestBatchReason !== undefined) {
      batchId = newest.find((c) => c.reason === q.latestBatchReason && !c.undoneAt && c.batchId)?.batchId;
      if (!batchId) return [];
    }
    const out = newest.filter(
      (c) =>
        (q.key === undefined || c.key === q.key) &&
        (batchId === undefined || c.batchId === batchId) &&
        (q.latestBatchReason === undefined || (c.reason === q.latestBatchReason && !c.undoneAt)),
    );
    return clone(q.limit === undefined ? out : out.slice(0, q.limit));
  }

  // Only undoneAt may be set, once: a change already undone keeps its first time.
  async markGenreChangesUndone(ids: string[], at: string): Promise<void> {
    const state = await this.load();
    const want = new Set(ids);
    for (const c of state.genreChanges ?? []) if (want.has(c.id) && !c.undoneAt) c.undoneAt = at;
    await this.save();
  }

  // The owner's genre vocabulary (0060), ordered by key, aliases by key, umbrellas sorted.
  async getGenreVocabulary(): Promise<GenreVocabulary> {
    const vocab = (await this.load()).genreVocab ?? {};
    return { genres: vocabImages(vocab, Object.keys(vocab)) };
  }

  // genre_vocabulary_write (0060): the same checks and refusals as the SQL, all or nothing.
  async writeGenreVocabulary(after: GenreVocabWriteRow[], meta: GenreVocabWriteMeta): Promise<GenreVocabChange> {
    if (!Array.isArray(after)) throw new Error('genre_vocabulary_write: p_after must be an array');
    if (!(meta.actor === 'owner' || (typeof meta.actor === 'string' && meta.actor.startsWith('system:')))) {
      throw new Error('genre_vocabulary_write: actor must be owner or system:<job>');
    }
    if (!VOCAB_OPERATIONS.has(meta.operation)) throw new Error(`genre_vocabulary_write: unknown operation ${meta.operation}`);
    if (!meta.reason?.trim() || !meta.summary?.trim()) throw new Error('genre_vocabulary_write: a reason and a summary are required');
    const state = await this.load();
    let change: GenreVocabChange | undefined;
    await this.mutateCanonical(state, () => {
      const vocab = (state.genreVocab ??= {});
      state.genreVocabChanges ??= [];
      const keys = after.map((r) => r.key);
      if (keys.some((k) => typeof k !== 'string' || !k.trim())) throw new Error('genre_vocabulary_write: every entry needs a key');
      if (new Set(keys).size !== keys.length) throw new Error('genre_vocabulary_write: a genre key is listed twice');
      const deleted = new Set(after.filter((r) => !r.image).map((r) => r.key));
      // Touched: the listed genres, and any genre that sits under one being deleted.
      const touched = new Set(keys);
      for (const g of Object.values(vocab)) {
        if (g.umbrellas.some((u) => deleted.has(u)) || (g.primaryParent && deleted.has(g.primaryParent)) || (g.relations ?? []).some((r) => deleted.has(r.target))) touched.add(g.key);
      }
      const before = vocabImages(vocab, [...touched], true);

      // Clear the listed genres' own links, and delete the genres with no image with every link to them.
      for (const k of keys) {
        const g = lookup(vocab, k);
        if (g) {
          g.aliases = [];
          g.umbrellas = [];
        }
      }
      for (const k of deleted) delete vocab[k];
      for (const g of Object.values(vocab)) g.umbrellas = g.umbrellas.filter((u) => !deleted.has(u));
      // As the foreign keys do: a deleted genre's links go, and a family or genre it parented is left ungrouped.
      for (const g of Object.values(vocab)) {
        if (g.primaryParent && deleted.has(g.primaryParent)) delete g.primaryParent;
        if (g.relations) {
          g.relations = g.relations.filter((r) => !deleted.has(r.target));
          if (!g.relations.length) delete g.relations;
        }
      }

      const aliasOwner = (aliasKey: string) => Object.values(vocab).find((g) => g.aliases.some((a) => a.key === aliasKey));
      // Every genre with an image first, so links between listed genres resolve.
      for (const r of after) {
        if (!r.image) continue;
        const name = typeof r.image.name === 'string' ? r.image.name.trim() : '';
        if (!name) throw new Error(`genre_vocabulary_write: genre ${r.key} needs a name`);
        if (aliasOwner(r.key)) throw new Error(`genre_vocabulary_write: ${r.key} is already another genre's alias`);
        const parent = typeof r.image.parent === 'string' ? r.image.parent.trim() : '';
        // An image with a level sets the taxonomy; one without keeps the genre's taxonomy as it is.
        const taxonomy = taxonomyOf(r.image.level !== undefined ? r.image : (lookup(vocab, r.key) ?? {}));
        vocab[r.key] = { key: r.key, name, ...(parent ? { parent } : {}), ...taxonomy, aliases: [], umbrellas: [] };
      }
      for (const r of after) {
        if (!r.image) continue;
        const g = vocab[r.key];
        for (const a of r.image.aliases ?? []) {
          const aliasKey = typeof a?.key === 'string' ? a.key : '';
          const alias = typeof a?.alias === 'string' ? a.alias.trim() : '';
          if (!aliasKey.trim() || !alias) throw new Error(`genre_vocabulary_write: an alias of ${r.key} needs a key and a spelling`);
          if (has(vocab, aliasKey)) throw new Error(`genre_vocabulary_write: alias key ${aliasKey} is already a genre key`);
          if (aliasOwner(aliasKey)) throw new Error(`genre_vocabulary_write: alias key ${aliasKey} is already an alias of another genre`);
          g.aliases.push({ key: aliasKey, alias });
        }
        for (const u of r.image.umbrellas ?? []) {
          if (u === r.key) throw new Error(`genre_vocabulary_write: ${r.key} cannot sit under itself`);
          if (!has(vocab, u)) throw new Error(`genre_vocabulary_write: umbrella ${u} is not a genre`);
          if (!g.umbrellas.includes(u)) g.umbrellas.push(u);
        }
      }

      // Umbrella loops: walk up from each new link's umbrella; reaching the genre itself is a loop.
      for (const k of keys) {
        for (const u of lookup(vocab, k)?.umbrellas ?? []) {
          const seen = new Set<string>();
          const todo = [u];
          while (todo.length) {
            const at = todo.pop()!;
            if (at === k) throw new Error(`genre_vocabulary_write: putting ${k} under ${u} makes an umbrella loop`);
            if (seen.has(at)) continue;
            seen.add(at);
            todo.push(...(lookup(vocab, at)?.umbrellas ?? []));
          }
        }
      }

      change = {
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        actor: meta.actor,
        operation: meta.operation,
        reason: meta.reason,
        summary: meta.summary,
        before,
        after: vocabImages(vocab, [...touched], true),
      };
      state.genreVocabChanges.push(change);
    });
    return clone(change!);
  }

  async listGenreVocabChanges(q: GenreVocabChangeQuery): Promise<GenreVocabChange[]> {
    const newest = [...((await this.load()).genreVocabChanges ?? [])].reverse().filter((c) => q.id === undefined || c.id === q.id);
    return clone(q.limit === undefined ? newest : newest.slice(0, q.limit));
  }

  // Only undoneAt may be set, once: a change already undone keeps its first time.
  async markGenreVocabChangesUndone(ids: string[], at: string): Promise<void> {
    const state = await this.load();
    const want = new Set(ids);
    for (const c of state.genreVocabChanges ?? []) if (want.has(c.id) && !c.undoneAt) c.undoneAt = at;
    await this.save();
  }

  // Artist orbits (0064). The same checks and refusals as artist_orbits_write and artist_orbits_undo.
  async listArtistOrbits(): Promise<ArtistOrbit[]> {
    return orbitImagesOf((await this.load()).artistOrbits ?? {}, null);
  }

  async writeArtistOrbits(next: ArtistOrbit[], replaceIds: string[], meta: ArtistOrbitMeta): Promise<ArtistOrbitChange> {
    checkOrbitActor(meta.actor);
    if (!meta.reason?.trim()) throw new ArtistOrbitError('A reason is required.', 400);
    const state = await this.load();
    const orbits = normalizeArtistOrbits(next, new Set(Object.keys(state.genreVocab ?? {})));
    const replace = (replaceIds ?? []).map((id) => (typeof id === 'string' ? id.trim() : ''));
    if (replace.some((id) => !id)) throw new ArtistOrbitError('An orbit id is required.', 400);
    let change: ArtistOrbitChange | undefined;
    await this.mutateCanonical(state, () => {
      const store = (state.artistOrbits ??= {});
      state.artistOrbitChanges ??= [];
      const touched = [...new Set([...replace, ...orbits.map((o) => o.id)])];
      const old = orbitImagesOf(store, touched);
      for (const id of touched) delete store[id];
      for (const o of orbits) store[o.id] = clone(o);
      change = {
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        actor: meta.actor,
        reason: meta.reason.trim(),
        old,
        new: orbitImagesOf(store, orbits.map((o) => o.id)),
      };
      state.artistOrbitChanges.push(change);
    });
    return clone(change!);
  }

  // Newest first.
  async listOrbitChanges(q: { limit: number }): Promise<ArtistOrbitChange[]> {
    const newest = [...((await this.load()).artistOrbitChanges ?? [])].reverse();
    return clone(newest.slice(0, q.limit));
  }

  // Refused: unknown (404), already undone (409), or an orbit in the change's 'new' image changed since (409).
  async undoOrbitChange(id: string, actor: string): Promise<ArtistOrbitChange> {
    checkOrbitActor(actor);
    const state = await this.load();
    let log: ArtistOrbitChange | undefined;
    await this.mutateCanonical(state, () => {
      const changes = (state.artistOrbitChanges ??= []);
      const change = changes.find((c) => c.id === id);
      if (!change) throw new ArtistOrbitError('No such orbit change.', 404);
      if (change.undoneAt) throw new ArtistOrbitError('That change was already undone.', 409);
      const store = (state.artistOrbits ??= {});
      const newIds = change.new.map((o) => o.id);
      if (JSON.stringify(orbitImagesOf(store, newIds)) !== JSON.stringify(change.new)) {
        throw new ArtistOrbitError('Changed since: an orbit changed after this change. Undo the later change first.', 409);
      }
      const ids = [...new Set([...newIds, ...change.old.map((o) => o.id)])];
      const before = orbitImagesOf(store, ids);
      for (const oid of ids) delete store[oid];
      for (const o of change.old) store[o.id] = clone(o);
      const at = new Date().toISOString();
      change.undoneAt = at;
      change.undoneBy = actor;
      log = { id: crypto.randomUUID(), at, actor, reason: 'Undo', old: before, new: orbitImagesOf(store, ids) };
      changes.push(log);
    });
    return clone(log!);
  }

  // seen_act_names() (0059): one row per key across every member's live events, the lowest spelling,
  // key and name only. Empty keys and names and vault ciphertext are skipped.
  async listSeenActNames(): Promise<Array<{ key: string; name: string }>> {
    const names = new Map<string, string>();
    for (const e of Object.values((await this.load()).events)) {
      if (e.deletedAt || !Array.isArray(e.seen)) continue;
      for (const a of e.seen) {
        const key = typeof a?.key === 'string' ? a.key.trim() : '';
        const name = typeof a?.name === 'string' ? a.name.trim() : '';
        if (!key || !name || a.name.startsWith('v1:')) continue;
        const had = names.get(key);
        if (had === undefined || name < had) names.set(key, name);
      }
    }
    return [...names].map(([key, name]) => ({ key, name }));
  }
}
