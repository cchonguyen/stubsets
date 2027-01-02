import type { GenreChangeQuery, GenreVocabChangeQuery, GenreVocabWriteMeta, GenreVocabWriteRow, GenreWriteMeta, GenreWriteRow } from '../types';
import type { ArtistGenres, GenreChange } from '../../../events/genres';
import type { GenreLevel, GenreRelation, GenreTier, GenreVocabChange, GenreVocabulary, VocabGenre } from '../../../events/genreTypes';
import { ArtistOrbitError, type ArtistOrbit, type ArtistOrbitChange, type ArtistOrbitMeta } from '../../../events/artistOrbits';
import { dbError } from '../../budget';
import { cmp, SupabaseRepoBase } from './shared';

// artist_genres row <-> ArtistGenres. The row's own fields only: artist_key and source are the row's key.
function genresRow(r: ArtistGenres) {
  return {
    name: r.name,
    mbid: r.mbid ?? null,
    genres: r.genres,
    source_url: r.sourceUrl ?? null,
    inputs: r.inputs ?? [],
    checked_at: r.checkedAt,
  };
}

function genresFromRow(r: any): ArtistGenres {
  return {
    key: r.artist_key,
    name: r.name,
    source: r.source,
    mbid: r.mbid ?? undefined,
    genres: r.genres ?? [],
    sourceUrl: r.source_url ?? undefined,
    inputs: r.inputs?.length ? r.inputs : undefined,
    checkedAt: r.checked_at,
  };
}

function genreChangeFromRow(r: any): GenreChange {
  return {
    id: r.id,
    key: r.artist_key,
    source: r.source,
    at: r.at,
    actor: r.actor,
    reason: r.reason,
    ...(r.batch_id ? { batchId: r.batch_id } : {}),
    before: r.before ? genresFromRow(r.before) : null,
    after: r.after ? genresFromRow(r.after) : null,
    ...(r.undone_at ? { undoneAt: r.undone_at } : {}),
  };
}

// A genre image from genre_changes or the write: aliases may carry key or alias_key.
function vocabGenreFromImage(g: any): VocabGenre {
  // A log image from 0063 on carries level and relations; a pre-0063 image carries neither.
  const taxonomy = g.level !== undefined && g.level !== null
    ? {
        level: String(g.level) as GenreLevel,
        ...(g.primaryParent ? { primaryParent: String(g.primaryParent) } : {}),
        ...(g.tier ? { tier: String(g.tier) as GenreTier } : {}),
        relations: ((g.relations ?? []) as any[]).map(vocabRelationFromImage),
      }
    : {};
  return {
    key: String(g.key),
    name: String(g.name),
    ...(g.parent ? { parent: String(g.parent) } : {}),
    ...taxonomy,
    aliases: ((g.aliases ?? []) as any[]).map((a) => ({ key: String(a.key ?? a.alias_key), alias: String(a.alias) })),
    umbrellas: ((g.umbrellas ?? []) as any[]).map(String),
  };
}

// The taxonomy of a genre row (0063). A plain genre (level 'genre') has no level key, and no
// relations key unless it has links, so the read looks as it did before 0063.
function vocabTaxonomyFromRow(g: any): Partial<VocabGenre> {
  return {
    ...(g.level && g.level !== 'genre' ? { level: g.level as GenreLevel } : {}),
    ...(g.primary_parent_key ? { primaryParent: String(g.primary_parent_key) } : {}),
    ...(g.specificity_tier ? { tier: g.specificity_tier as GenreTier } : {}),
  };
}

function vocabRelationFromImage(r: any): GenreRelation {
  return { target: String(r.target), type: r.type, weight: Number(r.weight), origin: r.origin };
}

// The image sent to genre_vocabulary_write. With a level, the taxonomy goes too, and relations
// default to [] so the write replaces them. Without one, the SQL keeps the genre's taxonomy as it is.
function vocabImageForWrite(img: VocabGenre) {
  return {
    name: img.name,
    aliases: img.aliases.map((a) => ({ alias_key: a.key, alias: a.alias })),
    umbrellas: img.umbrellas,
    ...(img.level !== undefined
      ? {
          level: img.level,
          ...(img.primaryParent !== undefined ? { primaryParent: img.primaryParent } : {}),
          ...(img.tier !== undefined ? { tier: img.tier } : {}),
          relations: (img.relations ?? []).map((r) => ({ target: r.target, type: r.type, weight: r.weight, origin: r.origin })),
        }
      : {}),
  };
}

// An orbit image (artist_orbits_images) as the store's ArtistOrbit.
function orbitFromImage(x: any): ArtistOrbit {
  return {
    id: x.id,
    anchorKeys: x.anchorKeys ?? [],
    ...(x.workingLabel ? { workingLabel: x.workingLabel } : {}),
    ...(x.parentGenreKey ? { parentGenreKey: x.parentGenreKey } : {}),
    origin: x.origin,
    members: ((x.members ?? []) as any[]).map((m) => ({ artistKey: m.artistKey, centrality: Number(m.centrality) as ArtistOrbit['members'][number]['centrality'] })),
  };
}

function orbitChangeFromRow(r: any): ArtistOrbitChange {
  return {
    id: r.id,
    old: ((r.old ?? []) as any[]).map(orbitFromImage),
    new: ((r.new ?? []) as any[]).map(orbitFromImage),
    actor: r.actor,
    reason: r.reason ?? '',
    at: r.at,
    ...(r.undone_at ? { undoneAt: r.undone_at } : {}),
    ...(r.undone_by ? { undoneBy: r.undone_by } : {}),
  };
}

// Raised exceptions from the orbit functions keep their meaning (stale and undone 409, no such change 404,
// other raised messages 400). Anything else is an error that carries its code, so the route can spot a missing function.
function orbitRpcError(op: string, error: { code?: string; message?: string }): Error {
  const msg = error.message ?? '';
  if (/stale|already undone/.test(msg)) return new ArtistOrbitError(msg, 409);
  if (/no such change/.test(msg)) return new ArtistOrbitError(msg, 404);
  if (error.code === 'P0001') return new ArtistOrbitError(msg, 400);
  const e = new Error(`Supabase ${op} failed (apply 0064_artist_orbits.sql): ${msg}`) as Error & { code?: string };
  e.code = error.code;
  return e;
}

function vocabChangeFromRow(r: any): GenreVocabChange {
  return {
    id: r.id,
    at: r.at,
    actor: r.actor,
    operation: r.operation,
    reason: r.reason,
    summary: r.summary,
    before: ((r.before ?? []) as any[]).map(vocabGenreFromImage),
    after: ((r.after ?? []) as any[]).map(vocabGenreFromImage),
    ...(r.undone_at ? { undoneAt: r.undone_at } : {}),
  };
}

export class SupabaseGenresRepo extends SupabaseRepoBase {
  async listArtistGenres() {
    const shared: ArtistGenres[] = [];
    for (let from = 0; ; from += 1000) {
      const page = (this.check(
        await this.db.from('artist_genres').select('*').order('artist_key').order('source').range(from, from + 999),
        'listArtistGenres (apply 0013_artist_genres.sql)',
      ) ?? []) as any[];
      for (const r of page) shared.push(genresFromRow(r));
      if (page.length < 1000) break;
    }
    if (!this.memberGenres) return shared;
    const own: ArtistGenres[] = [];
    for (let from = 0; ; from += 1000) {
      const page = (this.check(
        await this.mine(this.own('user_artist_genres').select('*')).order('artist_key').range(from, from + 999),
        'listArtistGenres (apply 0020_per_member_entities.sql)',
      ) ?? []) as any[];
      for (const r of page) {
        own.push({ key: r.artist_key, name: r.name, source: 'added', genres: r.genres ?? [], checkedAt: r.updated_at });
      }
      if (page.length < 1000) break;
    }
    return [...shared, ...own];
  }

  async listArtistGenresByKeys(keys: string[]): Promise<ArtistGenres[]> {
    const unique = [...new Set(keys.filter(Boolean))];
    if (!unique.length) return [];
    const shared: ArtistGenres[] = [];
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      const page = (this.check(
        await this.db.from('artist_genres').select('*').in('artist_key', chunk).order('artist_key').order('source'),
        'listArtistGenresByKeys (apply 0013_artist_genres.sql)',
      ) ?? []) as any[];
      for (const r of page) shared.push(genresFromRow(r));
    }
    if (!this.memberGenres) return shared;
    const own: ArtistGenres[] = [];
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      const page = (this.check(
        await this.mine(this.own('user_artist_genres').select('*').in('artist_key', chunk)).order('artist_key'),
        'listArtistGenresByKeys (apply 0020_per_member_entities.sql)',
      ) ?? []) as any[];
      for (const r of page) {
        own.push({ key: r.artist_key, name: r.name, source: 'added', genres: r.genres ?? [], checkedAt: r.updated_at });
      }
    }
    return [...shared, ...own];
  }

  async putArtistGenres(rows: ArtistGenres[]) {
    if (this.memberGenres) {
      // 'you' is still accepted from callers that have not moved to 'added'.
      if (rows.some((r) => r.source !== 'added' && r.source !== 'you')) throw new Error('A member can only keep genres they set themselves.');
      const chunk = rows.map((r) => this.stamp({ artist_key: r.key, name: r.name, genres: r.genres, updated_at: r.checkedAt }));
      if (chunk.length) this.check(await this.own('user_artist_genres').upsert(chunk, { onConflict: 'user_id,artist_key' }), 'putArtistGenres (apply 0020_per_member_entities.sql)');
      return;
    }
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500).map((r) => ({ artist_key: r.key, source: r.source, ...genresRow(r) }));
      if (chunk.length) this.check(await this.db.from('artist_genres').upsert(chunk), 'putArtistGenres (apply 0013_artist_genres.sql)');
    }
  }

  async deleteArtistGenres(key: string, source: ArtistGenres['source']) {
    if (this.memberGenres) {
      if (source === 'added' || source === 'you') this.check(await this.mine(this.own('user_artist_genres').delete().eq('artist_key', key)), 'deleteArtistGenres');
      return;
    }
    this.check(
      await this.db.from('artist_genres').delete().eq('artist_key', key).eq('source', source),
      'deleteArtistGenres (apply 0013_artist_genres.sql)',
    );
  }

  async writeArtistGenres(rows: GenreWriteRow[], meta: GenreWriteMeta): Promise<GenreChange[]> {
    this.ownerGenres();
    const changes: GenreChange[] = [];
    for (let i = 0; i < rows.length; i += 500) {
      const p_rows = rows.slice(i, i + 500).map((r) => ({ artist_key: r.key, source: r.source, row: r.row ? genresRow(r.row) : null }));
      const { data, error } = await this.db.rpc('artist_genres_write', {
        p_rows,
        p_actor: meta.actor,
        p_reason: meta.reason,
        p_batch: meta.batchId ?? null,
      });
      if (error) throw dbError(error, `Supabase writeArtistGenres failed (apply 0059_canonical_genres.sql): ${error.message}`);
      changes.push(...((data ?? []) as any[]).map(genreChangeFromRow));
    }
    return changes;
  }

  async listGenreChanges(q: GenreChangeQuery): Promise<GenreChange[]> {
    this.ownerGenres();
    let batchId = q.batchId;
    if (q.latestBatchReason !== undefined) {
      const latest = this.check(
        await this.db
          .from('artist_genre_changes')
          .select('batch_id')
          .eq('reason', q.latestBatchReason)
          .is('undone_at', null)
          .not('batch_id', 'is', null)
          .order('at', { ascending: false })
          .limit(1),
        'listGenreChanges (apply 0059_canonical_genres.sql)',
      ) as any[] | null;
      batchId = latest?.[0]?.batch_id;
      if (!batchId) return [];
    }
    const makeQuery = () => {
      let query: any = this.db.from('artist_genre_changes').select('*');
      if (q.key !== undefined) query = query.eq('artist_key', q.key);
      if (batchId !== undefined) query = query.eq('batch_id', batchId);
      if (q.latestBatchReason !== undefined) query = query.eq('reason', q.latestBatchReason).is('undone_at', null);
      return query.order('at', { ascending: false }).order('id', { ascending: true });
    };
    if (q.limit !== undefined) {
      const data = this.check(await makeQuery().limit(q.limit), 'listGenreChanges (apply 0059_canonical_genres.sql)') as any[] | null;
      return (data ?? []).map(genreChangeFromRow);
    }
    const out: GenreChange[] = [];
    for (let from = 0; ; from += 1000) {
      const page = (this.check(await makeQuery().range(from, from + 999), 'listGenreChanges (apply 0059_canonical_genres.sql)') ?? []) as any[];
      for (const r of page) out.push(genreChangeFromRow(r));
      if (page.length < 1000) break;
    }
    return out;
  }

  // The log is append-only: only undone_at may be set, once, so rows already undone are skipped.
  async markGenreChangesUndone(ids: string[], at: string): Promise<void> {
    this.ownerGenres();
    for (let i = 0; i < ids.length; i += 200) {
      this.check(
        await this.db.from('artist_genre_changes').update({ undone_at: at }).in('id', ids.slice(i, i + 200)).is('undone_at', null),
        'markGenreChangesUndone (apply 0059_canonical_genres.sql)',
      );
    }
  }

  async listSeenActNames(): Promise<Array<{ key: string; name: string }>> {
    this.ownerGenres();
    const out: Array<{ key: string; name: string }> = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await this.db.rpc('seen_act_names').order('artist_key').range(from, from + 999);
      if (error) throw dbError(error, `Supabase listSeenActNames failed (apply 0059_canonical_genres.sql): ${error.message}`);
      const page = (data ?? []) as any[];
      for (const r of page) out.push({ key: String(r.artist_key), name: String(r.name) });
      if (page.length < 1000) break;
    }
    return out;
  }

  // Genre vocabulary (0060). Every scope reads it through the service client: it holds no personal fields.
  private async vocabRows(table: string): Promise<any[]> {
    const out: any[] = [];
    for (let from = 0; ; from += 1000) {
      const rows = (this.check(await this.db.from(table).select('*').range(from, from + 999), 'getGenreVocabulary (apply 0060_genre_vocabulary.sql)') ?? []) as any[];
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  }

  async getGenreVocabulary(): Promise<GenreVocabulary> {
    const [genres, aliases, relations] = await Promise.all([
      this.vocabRows('genres'),
      this.vocabRows('genre_aliases'),
      this.vocabRows('genre_relations'),
    ]);
    const byKey = new Map<string, VocabGenre>();
    for (const g of [...genres].sort((a, b) => cmp(a.key, b.key))) {
      byKey.set(g.key, { key: g.key, name: g.name, ...vocabTaxonomyFromRow(g), aliases: [], umbrellas: [] });
    }
    for (const a of [...aliases].sort((x, y) => cmp(x.alias_key, y.alias_key))) byKey.get(a.genre_key)?.aliases.push({ key: a.alias_key, alias: a.alias });
    for (const u of [...relations].filter((x) => x.type === 'umbrella').sort((x, y) => cmp(x.target_key, y.target_key))) {
      byKey.get(u.source_key)?.umbrellas.push(u.target_key);
    }
    // Outgoing non-umbrella links only, attached to their source genre. A genre with none has no relations key.
    const linked = new Map<string, GenreRelation[]>();
    for (const r of [...relations].filter((x) => x.type !== 'umbrella').sort((x, y) => cmp(x.target_key, y.target_key) || cmp(x.type, y.type))) {
      const list = linked.get(r.source_key) ?? [];
      list.push({ target: r.target_key, type: r.type, weight: Number(r.weight), origin: r.origin });
      linked.set(r.source_key, list);
    }
    for (const [key, list] of linked) {
      const g = byKey.get(key);
      if (g) g.relations = list;
    }
    return { genres: [...byKey.values()] };
  }

  async writeGenreVocabulary(after: GenreVocabWriteRow[], meta: GenreVocabWriteMeta): Promise<GenreVocabChange> {
    this.ownerGenres();
    const p_after = after.map((r) => ({
      key: r.key,
      image: r.image ? vocabImageForWrite(r.image) : null,
    }));
    const { data, error } = await this.db.rpc('genre_vocabulary_write', {
      p_after,
      p_operation: meta.operation,
      p_actor: meta.actor,
      p_reason: meta.reason,
      p_summary: meta.summary,
    });
    if (error) throw dbError(error, `Supabase writeGenreVocabulary failed (apply 0060_genre_vocabulary.sql): ${error.message}`);
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) throw new Error('Supabase writeGenreVocabulary returned no change.');
    return vocabChangeFromRow(row);
  }

  async listGenreVocabChanges(q: GenreVocabChangeQuery): Promise<GenreVocabChange[]> {
    this.ownerGenres();
    const makeQuery = () => {
      let query: any = this.db.from('genre_changes').select('*');
      if (q.id !== undefined) query = query.eq('id', q.id);
      return query.order('at', { ascending: false }).order('id', { ascending: true });
    };
    if (q.limit !== undefined) {
      const data = this.check(await makeQuery().limit(q.limit), 'listGenreVocabChanges (apply 0060_genre_vocabulary.sql)') as any[] | null;
      return (data ?? []).map(vocabChangeFromRow);
    }
    const data = await this.paginate<any>(
      (from, to) => makeQuery().range(from, to),
      'listGenreVocabChanges (apply 0060_genre_vocabulary.sql)',
    );
    return data.map(vocabChangeFromRow);
  }

  // The log is append-only: only undone_at may be set, once, so rows already undone are skipped.
  async markGenreVocabChangesUndone(ids: string[], at: string): Promise<void> {
    this.ownerGenres();
    for (let i = 0; i < ids.length; i += 200) {
      this.check(
        await this.db.from('genre_changes').update({ undone_at: at }).in('id', ids.slice(i, i + 200)).is('undone_at', null),
        'markGenreVocabChangesUndone (apply 0060_genre_vocabulary.sql)',
      );
    }
  }

  // Artist orbits (0064). The RPCs run with the service key. Without migration 0064 the call fails with
  // PGRST202 or 42883, which the genre routes answer with no orbits.
  async listArtistOrbits(): Promise<ArtistOrbit[]> {
    const { data, error } = await this.db.rpc('artist_orbits_images', { ids: null });
    if (error) throw orbitRpcError('listArtistOrbits', error);
    return ((data ?? []) as any[]).map(orbitFromImage);
  }

  async writeArtistOrbits(next: ArtistOrbit[], replaceIds: string[], meta: ArtistOrbitMeta): Promise<ArtistOrbitChange> {
    this.ownerGenres();
    const { data, error } = await this.db.rpc('artist_orbits_write', {
      next,
      replace_ids: replaceIds,
      actor: meta.actor,
      reason: meta.reason,
    });
    if (error) throw orbitRpcError('writeArtistOrbits', error);
    return this.orbitChangeById(data as string);
  }

  async listOrbitChanges(q: { limit: number }): Promise<ArtistOrbitChange[]> {
    this.ownerGenres();
    const { data, error } = await this.db.from('artist_orbit_changes').select('*').order('at', { ascending: false }).limit(q.limit);
    if (error) throw orbitRpcError('listOrbitChanges', error);
    return ((data ?? []) as any[]).map(orbitChangeFromRow);
  }

  async undoOrbitChange(id: string, actor: string): Promise<ArtistOrbitChange> {
    this.ownerGenres();
    const { data, error } = await this.db.rpc('artist_orbits_undo', { change_id: id, actor });
    if (error) throw orbitRpcError('undoOrbitChange', error);
    return this.orbitChangeById(data as string);
  }

  private async orbitChangeById(id: string): Promise<ArtistOrbitChange> {
    const { data, error } = await this.db.from('artist_orbit_changes').select('*').eq('id', id).single();
    if (error) throw orbitRpcError('orbit change', error);
    return orbitChangeFromRow(data);
  }
}
