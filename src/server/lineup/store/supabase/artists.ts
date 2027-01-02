import type { SupabaseClient } from '@supabase/supabase-js';
import type { ArtistIdentity, ArtistPortrait, EditionArtistRef, PortraitHealthCounts } from '../../types';
import {
  ArtistIdTakenError,
  artistNeedsPortrait,
  type ArtistPerformanceRow,
  assertNoPersonalFields,
  type CanonicalApplyResult,
  CanonicalStoreError,
  type CanonicalUndoResult,
  computePortraitHealthCounts,
  isCanonicalOperation,
} from '../types';
import { dbError, runReserved } from '../../budget';
import { normalizeName } from '../../normalizeName';
import {
  pickMergedPortrait,
  portraitsForCanonicalApply,
  portraitsForCanonicalUndo,
  type CanonicalOperation,
  type SqlCanonicalEntry,
} from '../../../entities/canonicalManage';
import { ARTIST_CLEANUP_ORDER, type ArtistCleanupReport, type ArtistCleanupRow } from '../../../entities/artistCleanupCsv';
import type { ArtistEditionRow, HistoryEntry } from '../../../entities/types';
import { performanceRow, SupabaseRepoBase, type SupabaseStoreContext, toPerformance } from './shared';

export interface SupabaseArtistsDeps {
  listEditionArtistRefs: (opts?: { editionIds?: string[]; artistKey?: string; verifiedOnly?: boolean }) => Promise<EditionArtistRef[]>;
  getEntityHistory: (id: string) => Promise<HistoryEntry | null>;
}

export class SupabaseArtistsRepo extends SupabaseRepoBase {
  private static readonly ARTIST_COLUMNS = 'key, name, mbid, resolved_at, alter_ego_of';
  private static readonly PORTRAIT_LIST_COLUMNS =
    'artist_key, mbid, portrait_status, portrait_key, portrait_key_96, portrait_source, spotify_id, portrait_locked, portrait_error, portrait_key_lg, portrait_keep_small, updated_at';

  constructor(
    ctx: SupabaseStoreContext,
    private readonly deps: SupabaseArtistsDeps,
  ) {
    super(ctx);
  }

  async getAliases() {
    const rows = await this.paginate<any>(
      (from, to) => this.db.from('artist_aliases').select('*').order('alias_normalized').range(from, to),
      'getAliases',
    );
    const out: Record<string, string> = {};
    for (const r of rows) out[r.alias_normalized] = r.canonical_name;
    return out;
  }

  async putAliases(aliases: Record<string, string>) {
    const rows = Object.entries(aliases).map(([alias, name]) => ({ alias_normalized: alias, canonical_name: name }));
    if (rows.length) this.check(await this.db.from('artist_aliases').upsert(rows), 'putAliases');
  }

  async deleteAlias(alias: string) {
    this.check(await this.db.from('artist_aliases').delete().eq('alias_normalized', alias), 'deleteAlias');
  }

  private rowToArtist(r: any): ArtistIdentity {
    return {
      key: r.key,
      name: r.name,
      mbid: r.mbid ?? undefined,
      resolvedAt: r.resolved_at ?? undefined,
      ...(r.alter_ego_of ? { alterEgoOf: r.alter_ego_of } : {}),
    };
  }

  async verifiedArtistEditionCounts(): Promise<Map<string, number>> {
    if (typeof (this.db as any).rpc === 'function') {
      const res = await this.db.rpc('canonical_artist_edition_counts');
      if (!res.error) {
        return new Map(
          ((res.data ?? []) as Array<{ artist_key: string; edition_count: number }>).map((r) => [
            r.artist_key,
            Number(r.edition_count ?? 0),
          ]),
        );
      }
      const err = res.error as { code?: string; message?: string };
      const msg = err.message ?? '';
      const missingRpc =
        err.code === '42883' ||
        err.code === 'PGRST202' ||
        /could not find the function|does not exist/i.test(msg) ||
        (!err.code && /canonical_artist_edition_counts/i.test(msg));
      if (!missingRpc) {
        this.check(res as { data: unknown; error: { message: string } | null }, 'verifiedArtistEditionCounts');
      }
    }
    const counts = new Map<string, number>();
    for (const ref of await this.deps.listEditionArtistRefs({ verifiedOnly: true })) {
      counts.set(ref.artistKey, (counts.get(ref.artistKey) ?? 0) + 1);
    }
    return counts;
  }

  async getArtist(key: string) {
    const r = this.check(
      await this.db.from('canonical_artists').select(SupabaseArtistsRepo.ARTIST_COLUMNS).eq('key', key).maybeSingle(),
      'getArtist',
    );
    return r ? this.rowToArtist(r) : null;
  }

  async resolveArtistKey(normalized: string): Promise<string | null> {
    if (!normalized) return null;
    const alias = this.check(
      await this.db.from('artist_aliases').select('canonical_name').eq('alias_normalized', normalized).maybeSingle(),
      'resolveArtistKey alias',
    ) as { canonical_name?: string } | null;
    const target = alias?.canonical_name ? normalizeName(alias.canonical_name) || normalized : normalized;
    const artist = this.check(
      await this.db.from('canonical_artists').select('key').eq('key', target).maybeSingle(),
      'resolveArtistKey artist',
    ) as { key?: string } | null;
    return artist?.key ?? null;
  }

  async resolveArtistKeys(normalizedNames: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const unique = [...new Set(normalizedNames.map((n) => n.trim()).filter(Boolean))];
    if (!unique.length) return out;
    const directRows = (this.check(
      await this.db.from('canonical_artists').select('key').in('key', unique).limit(200),
      'resolveArtistKeys direct',
    ) as Array<{ key?: string }> | null) ?? [];
    for (const r of directRows) {
      if (r.key) out.set(r.key, r.key);
    }
    const unmatched = unique.filter((n) => !out.has(n));
    if (unmatched.length) {
      const aliasRows = (this.check(
        await this.db.from('artist_aliases').select('alias_normalized, canonical_name').in('alias_normalized', unmatched).limit(200),
        'resolveArtistKeys aliases',
      ) as Array<{ alias_normalized?: string; canonical_name?: string }> | null) ?? [];
      for (const r of aliasRows) {
        const aliasNorm = r.alias_normalized?.trim();
        const targetKey = r.canonical_name ? normalizeName(r.canonical_name) : '';
        if (aliasNorm && targetKey) out.set(aliasNorm, targetKey);
      }
    }
    return out;
  }

  async getArtists(keys: string[]) {
    const out: ArtistIdentity[] = [];
    // In chunks, so the query string stays short.
    for (let i = 0; i < keys.length; i += 200) {
      const rows = this.check(
        await this.db.from('canonical_artists').select(SupabaseArtistsRepo.ARTIST_COLUMNS).in('key', keys.slice(i, i + 200)),
        'getArtists',
      );
      for (const r of (rows ?? []) as any[]) out.push(this.rowToArtist(r));
    }
    return out;
  }

  async ensureArtists(list: ArtistIdentity[]) {
    const rows = [...new Map(list.map((a) => [a.key, { key: a.key, name: a.name }])).values()];
    if (!rows.length) return;
    this.check(
      await this.db.from('canonical_artists').upsert(rows, { onConflict: 'key', ignoreDuplicates: true }),
      'ensureArtists',
    );
  }

  async upsertArtist(a: ArtistIdentity) {
    const row: Record<string, unknown> = {
      key: a.key,
      name: a.name,
      mbid: a.mbid ?? null,
      resolved_at: a.resolvedAt ?? null,
      ...(a.alterEgoOf !== undefined ? { alter_ego_of: a.alterEgoOf || null } : {}),
    };
    const res = await this.db.from('canonical_artists').upsert(row);
    const err = res.error as { code?: string; message: string } | null;
    if (err && a.mbid && err.code === '23505' && /mbid/.test(err.message)) throw new ArtistIdTakenError(a.key, a.mbid);
    this.check(res, 'upsertArtist');
  }

  // Counts come from the canonical_community_counts() function (migration 0033),
  // which returns only a name key and a number.
  async communityCounts(): Promise<Map<string, number> | null> {
    const { data, error } = await this.db.rpc('canonical_community_counts');
    if (error) throw dbError(error, `Supabase communityCounts failed: ${error.message}`);
    return new Map((data ?? []).map((r: { name_key: string; member_count: number }) => [r.name_key, r.member_count]));
  }

  async listArtists() {
    const out: ArtistIdentity[] = [];
    for (let from = 0; ; from += 1000) {
      const rows = this.check(
        await this.db.from('canonical_artists').select(SupabaseArtistsRepo.ARTIST_COLUMNS).order('key').range(from, from + 999),
        'listArtists',
      );
      for (const r of (rows ?? []) as any[]) out.push(this.rowToArtist(r));
      if (!rows || rows.length < 1000) break;
    }
    return out;
  }

  async listArtistNames(): Promise<Array<{ key: string; name: string }>> {
    const out: Array<{ key: string; name: string }> = [];
    for (let from = 0; ; from += 1000) {
      const rows = this.check(
        await this.db.from('canonical_artists').select('key, name').order('key').range(from, from + 999),
        'listArtistNames',
      );
      for (const r of (rows ?? []) as Array<{ key: string; name: string }>) out.push({ key: r.key, name: r.name });
      if (!rows || rows.length < 1000) break;
    }
    return out;
  }

  async listCanonicalArtistNames(): Promise<Array<{ key: string; name: string }>> {
    const out: Array<{ key: string; name: string }> = [];
    for (let from = 0; ; from += 1000) {
      const rows = (this.check(
        await this.db.from('canonical_artists').select('key, name').order('name').range(from, from + 999),
        'listCanonicalArtistNames',
      ) ?? []) as Array<{ key?: string; name?: string }>;
      for (const r of rows) {
        if (r.key && r.name) out.push({ key: r.key, name: r.name });
      }
      if (rows.length < 1000) return out;
    }
  }

  async countArtistIdCollisions(): Promise<number> {
    const { count, error } = await this.db.from('artist_id_collisions').select('artist_key', { count: 'exact', head: true });
    if (error) throw dbError(error, `Supabase countArtistIdCollisions failed: ${error.message}`);
    return count ?? 0;
  }

  async listArtistIdCollisions(): Promise<[string, string][]> {
    const rows = await this.paginate<any>(
      (from, to) => this.db.from('artist_id_collisions').select('artist_key, other_key').order('artist_key').order('other_key').range(from, to),
      'listArtistIdCollisions',
    );
    return rows.map((r) => [r.artist_key, r.other_key]);
  }

  async recordArtistIdCollision(artistKey: string, mbid: string) {
    const holders = this.check(
      await this.db.from('canonical_artists').select('key').eq('mbid', mbid).limit(1),
      'recordArtistIdCollision holder',
    );
    const other = ((holders ?? []) as any[])[0]?.key as string | undefined;
    if (!other || other === artistKey) return;
    this.check(
      await this.db
        .from('artist_id_collisions')
        .upsert({ artist_key: artistKey, other_key: other, mbid, found_at: new Date().toISOString() }, { onConflict: 'artist_key,other_key' }),
      'recordArtistIdCollision',
    );
  }

  async listArtistNotSame(): Promise<[string, string][]> {
    const rows = await this.paginate<any>(
      (from, to) => this.db.from('artist_not_same').select('a_key, b_key').order('a_key').order('b_key').range(from, to),
      'listArtistNotSame',
    );
    return rows.map((r) => [r.a_key, r.b_key]);
  }

  async addArtistNotSame(pairs: [string, string][]) {
    const rows = pairs
      .map(([a, b]) => (a < b ? { a_key: a, b_key: b } : { a_key: b, b_key: a }))
      .filter((r) => r.a_key !== r.b_key);
    if (rows.length) this.check(await this.db.from('artist_not_same').upsert(rows, { onConflict: 'a_key,b_key' }), 'addArtistNotSame');
  }

  async deleteArtists(keys: string[]) {
    if (keys.length) this.check(await this.db.from('canonical_artists').delete().in('key', keys), 'deleteArtists');
  }

  // Canonical artist portraits (migration 0071, docs/specs/artist-portraits.md).
  private ownerPortraits(): void {
    if (this.scope && this.scope.role !== 'owner') throw new CanonicalStoreError('forbidden', 'Only the owner can do this.');
  }

  private rowToArtistPortrait(r: any): ArtistPortrait {
    return {
      artistKey: r.artist_key,
      ...(r.mbid != null ? { mbid: r.mbid } : {}),
      portraitStatus: r.portrait_status,
      ...(r.portrait_key != null ? { portraitKey: r.portrait_key } : {}),
      ...(r.portrait_key_96 != null ? { portraitKey96: r.portrait_key_96 } : {}),
      ...(r.portrait_source != null ? { portraitSource: r.portrait_source } : {}),
      ...(r.spotify_id != null ? { spotifyId: r.spotify_id } : {}),
      portraitLocked: Boolean(r.portrait_locked),
      ...(r.portrait_fetched_at != null ? { portraitFetchedAt: r.portrait_fetched_at } : {}),
      ...(r.portrait_error != null ? { portraitError: r.portrait_error } : {}),
      ...(r.source_url != null ? { sourceUrl: r.source_url } : {}),
      ...(r.width != null ? { width: Number(r.width) } : {}),
      ...(r.height != null ? { height: Number(r.height) } : {}),
      ...(r.mime != null ? { mime: r.mime } : {}),
      ...(r.retry_after != null ? { retryAfter: r.retry_after } : {}),
      ...(r.portrait_key_lg != null ? { portraitKeyLg: r.portrait_key_lg } : {}),
      ...(r.lg_width != null ? { lgWidth: Number(r.lg_width) } : {}),
      ...(r.portrait_keep_small ? { portraitKeepSmall: true } : {}),
      updatedAt: r.updated_at,
    };
  }

  private artistPortraitToRow(p: ArtistPortrait) {
    return {
      artist_key: p.artistKey,
      mbid: p.mbid ?? null,
      portrait_status: p.portraitStatus,
      portrait_key: p.portraitKey ?? null,
      portrait_key_96: p.portraitKey96 ?? null,
      portrait_source: p.portraitSource ?? null,
      spotify_id: p.spotifyId ?? null,
      portrait_locked: Boolean(p.portraitLocked),
      portrait_fetched_at: p.portraitFetchedAt ?? null,
      portrait_error: p.portraitError ?? null,
      source_url: p.sourceUrl ?? null,
      width: p.width ?? null,
      height: p.height ?? null,
      mime: p.mime ?? null,
      retry_after: p.retryAfter ?? null,
      portrait_key_lg: p.portraitKeyLg ?? null,
      lg_width: p.lgWidth ?? null,
      portrait_keep_small: Boolean(p.portraitKeepSmall),
      updated_at: p.updatedAt,
    };
  }

  async getArtistPortrait(artistKey: string): Promise<ArtistPortrait | null> {
    const r = this.check(
      await this.db.from('canonical_artist_portraits').select('*').eq('artist_key', artistKey).maybeSingle(),
      'getArtistPortrait',
    );
    return r ? this.rowToArtistPortrait(r) : null;
  }

  async getArtistPortraits(artistKeys: string[]): Promise<ArtistPortrait[]> {
    const unique = [...new Set(artistKeys)];
    const out: ArtistPortrait[] = [];
    for (let i = 0; i < unique.length; i += 200) {
      const rows = this.check(
        await this.db.from('canonical_artist_portraits').select('*').in('artist_key', unique.slice(i, i + 200)),
        'getArtistPortraits',
      );
      for (const r of (rows ?? []) as any[]) out.push(this.rowToArtistPortrait(r));
    }
    return out;
  }

  async listArtistPortraits(): Promise<ArtistPortrait[]> {
    const out: ArtistPortrait[] = [];
    for (let from = 0; ; from += 1000) {
      const rows = this.check(
        await this.db.from('canonical_artist_portraits').select(SupabaseArtistsRepo.PORTRAIT_LIST_COLUMNS).order('artist_key').range(from, from + 999),
        'listArtistPortraits',
      );
      for (const r of (rows ?? []) as any[]) out.push(this.rowToArtistPortrait(r));
      if (!rows || rows.length < 1000) break;
    }
    return out;
  }

  async upsertArtistPortrait(portrait: ArtistPortrait): Promise<void> {
    this.ownerPortraits();
    assertNoPersonalFields(portrait);
    this.check(
      await this.db.from('canonical_artist_portraits').upsert(this.artistPortraitToRow(portrait), { onConflict: 'artist_key' }),
      'upsertArtistPortrait',
    );
  }

  async upsertArtistPortraits(portraits: ArtistPortrait[]): Promise<void> {
    this.ownerPortraits();
    if (!portraits.length) return;
    assertNoPersonalFields(portraits);
    const deduped = [...new Map(portraits.map((p) => [p.artistKey, p])).values()];
    this.check(
      await this.db
        .from('canonical_artist_portraits')
        .upsert(deduped.map((p) => this.artistPortraitToRow(p)), { onConflict: 'artist_key' }),
      'upsertArtistPortraits',
    );
  }

  async deleteArtistPortrait(artistKey: string): Promise<void> {
    this.ownerPortraits();
    this.check(
      await this.db.from('canonical_artist_portraits').delete().eq('artist_key', artistKey),
      'deleteArtistPortrait',
    );
  }

  async listPortraitsNeedingLarge(limit: number): Promise<Array<{ artistKey: string; spotifyId: string }>> {
    const cap = Math.max(0, Math.floor(limit));
    if (cap === 0) return [];
    const rows = this.check(await this.db.rpc('portraits_needing_large', { p_limit: cap }), 'listPortraitsNeedingLarge');
    return ((rows ?? []) as any[])
      .filter((r) => r.artist_key && r.spotify_id)
      .map((r) => ({ artistKey: String(r.artist_key), spotifyId: String(r.spotify_id) }));
  }

  async listArtistsNeedingPortraits(limit: number, now: Date = new Date()): Promise<ArtistIdentity[]> {
    const cap = Math.max(0, Math.floor(limit));
    if (cap === 0) return [];
    if (typeof (this.db as any).rpc === 'function') {
      const res = await this.db.rpc('artists_needing_portraits', {
        p_limit: cap,
        p_now: now.toISOString(),
      });
      if (!res.error) {
        return ((res.data ?? []) as any[]).map((r) => this.rowToArtist(r));
      }
      const err = res.error as { code?: string; message?: string };
      const msg = err.message ?? '';
      const missingRpc =
        err.code === '42883' ||
        err.code === 'PGRST202' ||
        /could not find the function|does not exist/i.test(msg) ||
        (!err.code && /artists_needing_portraits/i.test(msg));
      if (!missingRpc) {
        this.check(res as { data: unknown; error: { message: string } | null }, 'listArtistsNeedingPortraits');
      }
    }
    const out: ArtistIdentity[] = [];
    for (let from = 0; out.length < cap; from += 1000) {
      const rows = this.check(
        await this.db
          .from('canonical_artists')
          .select('key, name, mbid, resolved_at, alter_ego_of, canonical_artist_portraits(mbid, portrait_status, portrait_locked, retry_after)')
          .not('mbid', 'is', null)
          .order('key')
          .range(from, from + 999),
        'listArtistsNeedingPortraits',
      ) as any[] | null;
      const page = rows ?? [];
      for (const r of page) {
        const rawPortrait = Array.isArray(r.canonical_artist_portraits)
          ? r.canonical_artist_portraits[0]
          : r.canonical_artist_portraits;
        const portrait = rawPortrait
          ? {
              mbid: rawPortrait.mbid ?? undefined,
              portraitStatus: rawPortrait.portrait_status,
              portraitLocked: Boolean(rawPortrait.portrait_locked),
              retryAfter: rawPortrait.retry_after ?? undefined,
            }
          : null;
        const artist = this.rowToArtist(r);
        if (artistNeedsPortrait(artist, portrait, now)) {
          out.push(artist);
          if (out.length >= cap) break;
        }
      }
      if (page.length < 1000) break;
    }
    return out;
  }

  async portraitHealthCounts(): Promise<PortraitHealthCounts> {
    const fetchEligibleKeys = async (): Promise<string[]> => {
      const keys: string[] = [];
      for (let from = 0; ; from += 1000) {
        const rows = this.check(
          await this.db.from('canonical_artists').select('key').not('mbid', 'is', null).order('key').range(from, from + 999),
          'portraitHealthCounts artists',
        ) as any[] | null;
        const page = rows ?? [];
        for (const r of page) keys.push(r.key);
        if (page.length < 1000) break;
      }
      return keys;
    };
    const fetchPortraitSummaries = async (): Promise<Array<Pick<ArtistPortrait, 'artistKey' | 'portraitStatus' | 'portraitSource'>>> => {
      const out: Array<Pick<ArtistPortrait, 'artistKey' | 'portraitStatus' | 'portraitSource'>> = [];
      for (let from = 0; ; from += 1000) {
        const rows = this.check(
          await this.db
            .from('canonical_artist_portraits')
            .select('artist_key, portrait_status, portrait_source')
            .order('artist_key')
            .range(from, from + 999),
          'portraitHealthCounts portraits',
        ) as any[] | null;
        const page = rows ?? [];
        for (const r of page) {
          out.push({
            artistKey: r.artist_key,
            portraitStatus: r.portrait_status,
            ...(r.portrait_source != null ? { portraitSource: r.portrait_source } : {}),
          });
        }
        if (page.length < 1000) break;
      }
      return out;
    };
    const [eligibleKeys, portraits] = await Promise.all([fetchEligibleKeys(), fetchPortraitSummaries()]);
    return computePortraitHealthCounts(eligibleKeys, portraits);
  }

  async artistPerformances(keys: string[]): Promise<ArtistPerformanceRow[]> {
    const out: ArtistPerformanceRow[] = [];
    for (let i = 0; i < keys.length; i += 200) {
      const chunk = keys.slice(i, i + 200);
      const rows = await this.paginate<any>(
        (from, to) => this.db.from('performances').select('*').in('artist_key', chunk).order('id').range(from, to),
        'artistPerformances',
      );
      for (const r of rows) out.push({ id: r.id, editionId: r.edition_id, ...toPerformance(r) });
    }
    return out;
  }

  // One containment query per key (jsonb @>), so the guests column needs no index for these rare owner edits.
  async guestPerformances(keys: string[]): Promise<ArtistPerformanceRow[]> {
    const out = new Map<string, ArtistPerformanceRow>();
    for (const key of [...new Set(keys)]) {
      const rows = await this.paginate<any>(
        (from, to) =>
          this.db.from('performances').select('*').filter('guests', 'cs', JSON.stringify([{ artistKey: key }])).order('id').range(from, to),
        'guestPerformances',
      );
      for (const r of rows) out.set(r.id, { id: r.id, editionId: r.edition_id, ...toPerformance(r) });
    }
    return [...out.values()];
  }

  // Canonical artist apply and Undo (migration 0037). The RPCs check the owner, the fingerprint and the
  // current state themselves, under row locks. This side sends named parameters and maps the error codes.
  // Migrations 0067 and 0090 restrict these SECURITY DEFINER RPCs to service_role, so enforce the owner
  // check here and invoke them via this.db (matching every other RPC in SupabaseLineupStore).
  // canonicalUserId() still passes p_user_id so owner-scoped tables stay scoped to the owner.
  private canonicalClient(): SupabaseClient {
    if (this.scope && this.scope.role !== 'owner') throw new CanonicalStoreError('forbidden', 'Only the owner can do this.');
    return this.db;
  }

  private canonicalUserId(): string | null {
    return this.scope ? this.scope.userId : null;
  }

  private canonicalRpcError(error: { code?: string; message: string }, what: string): CanonicalStoreError {
    if (error.code === 'P0409') return new CanonicalStoreError('stale', error.message);
    if (error.code === '42501') return new CanonicalStoreError('forbidden', error.message);
    return new CanonicalStoreError('generic', `Supabase ${what} failed: ${error.message}`);
  }

  private rememberCanonicalPortraits(id: string, portraits: ArtistPortrait[]): void {
    this.ctx.canonicalPortraitSnapshots.set(id, portraits.map((p) => ({ ...p })));
    if (this.ctx.canonicalPortraitSnapshots.size > 100) {
      const oldest = this.ctx.canonicalPortraitSnapshots.keys().next().value;
      if (oldest !== undefined) this.ctx.canonicalPortraitSnapshots.delete(oldest);
    }
  }

  private async safeSnapshotPortraits(keys: string[]): Promise<ArtistPortrait[]> {
    const unique = [...new Set(keys.filter(Boolean))];
    if (!unique.length || typeof (this.db as any)?.from !== 'function') return [];
    try {
      return await this.getArtistPortraits(unique);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/does not exist|schema cache|not a function/i.test(msg)) return [];
      throw err;
    }
  }

  async canonicalArtistFingerprint(entry: SqlCanonicalEntry): Promise<string> {
    const { data, error } = await this.canonicalClient().rpc('canonical_artist_fingerprint', {
      p_entry: entry,
      p_user_id: this.canonicalUserId(),
    });
    if (error) throw this.canonicalRpcError(error, 'canonical_artist_fingerprint');
    if (typeof data !== 'string') throw new CanonicalStoreError('generic', 'Supabase canonical_artist_fingerprint returned no fingerprint.');
    return data;
  }

  async applyCanonicalArtistChange(entry: SqlCanonicalEntry, fingerprint: string): Promise<CanonicalApplyResult> {
    const client = this.canonicalClient();
    const beforeKeys = (entry?.canonical?.artists?.before ?? []).map((a) => a.key);
    const afterKeys = (entry?.canonical?.artists?.after ?? []).map((a) => a.key);
    const touchedKeys = entry?.canonical
      ? [...new Set([entry.canonical.key, ...beforeKeys, ...afterKeys])]
      : [];
    const beforePortraits = await this.safeSnapshotPortraits(touchedKeys);

    const { data, error } = await client.rpc('canonical_apply_artist_change', {
      p_fingerprint: fingerprint,
      p_entry: entry,
      p_user_id: this.canonicalUserId(),
    });
    if (error) throw this.canonicalRpcError(error, 'canonical_apply_artist_change');

    // 0037 deletes and re-inserts canonical_artists rows for every key in artists.before, triggering
    // ON DELETE CASCADE on canonical_artist_portraits. Restore/carry portraits inside runReserved() (§6.3).
    if (entry?.canonical && beforePortraits.length > 0) {
      this.rememberCanonicalPortraits(entry.id, beforePortraits);
      const toRestore = portraitsForCanonicalApply({
        operation: entry.operation,
        key: entry.canonical.key,
        beforeKeys,
        afterKeys,
        beforePortraits,
      });
      if (toRestore.length > 0) {
        await runReserved(() => this.upsertArtistPortraits(toRestore));
      }
    }
    return data as CanonicalApplyResult;
  }

  async undoCanonicalArtistChange(historyId: string): Promise<CanonicalUndoResult> {
    const client = this.canonicalClient();
    type UndoHistoryEntry = {
      operation: CanonicalOperation;
      canonical?: { key: string; artists?: { before?: Array<{ key: string }>; after?: Array<{ key: string }> } };
    };
    let histEntry: UndoHistoryEntry | null = null;
    if (typeof (this.db as any)?.from === 'function') {
      try {
        const hist = await this.deps.getEntityHistory(historyId);
        if (hist && isCanonicalOperation(hist.operation) && hist.canonical) {
          histEntry = hist as unknown as UndoHistoryEntry;
        }
      } catch {
        // Best-effort: tolerate minimal RPC-only test mocks without blocking undo.
      }
    }
    const beforeKeys = (histEntry?.canonical?.artists?.before ?? []).map((a) => a.key);
    const afterKeys = (histEntry?.canonical?.artists?.after ?? []).map((a) => a.key);
    const touchedKeys = histEntry?.canonical
      ? [...new Set([histEntry.canonical.key, ...beforeKeys, ...afterKeys])]
      : [];
    const currentPortraits = await this.safeSnapshotPortraits(touchedKeys);

    const { data, error } = await client.rpc('canonical_undo_artist_change', {
      p_history_id: historyId,
      p_user_id: this.canonicalUserId(),
    });
    if (error) throw this.canonicalRpcError(error, 'canonical_undo_artist_change');

    // Restore pre-change portraits (or reverse-mapped current portraits) after 0037 undo cascade (§6.3).
    const savedBefore = this.ctx.canonicalPortraitSnapshots.get(historyId);
    if (histEntry?.canonical && (currentPortraits.length > 0 || (savedBefore && savedBefore.length > 0))) {
      const toRestore = portraitsForCanonicalUndo({
        operation: histEntry.operation,
        key: histEntry.canonical.key,
        beforeKeys,
        afterKeys,
        currentPortraits,
        savedBeforePortraits: savedBefore,
      });
      if (toRestore.length > 0) {
        await runReserved(() => this.upsertArtistPortraits(toRestore));
      }
    } else if (!histEntry?.canonical && savedBefore && savedBefore.length > 0) {
      await runReserved(() => this.upsertArtistPortraits(savedBefore));
    }
    this.ctx.canonicalPortraitSnapshots.delete(historyId);
    return data as CanonicalUndoResult;
  }

  // performances is keyed by `id` (migration 0029 replaced the (edition_id, artist_key) key), so there is no
  // unique constraint for an ON CONFLICT upsert. Replace each artist's rows in the given editions instead:
  // delete per artist key and chunk of editions, then insert the full rows.
  async putArtistPerformances(rows: ArtistEditionRow[]) {
    if (!rows.length) return;
    const byKey = new Map<string, ArtistEditionRow[]>();
    for (const r of rows) byKey.set(r.artistKey, [...(byKey.get(r.artistKey) ?? []), r]);
    for (const [artistKey, group] of byKey) {
      const editionIds = [...new Set(group.map((r) => r.editionId))];
      for (let i = 0; i < editionIds.length; i += 200) {
        this.check(
          await this.db.from('performances').delete().eq('artist_key', artistKey).in('edition_id', editionIds.slice(i, i + 200)),
          'putArtistPerformances clear',
        );
      }
      const inserts = group.map((r) => performanceRow(r.editionId, r));
      for (let i = 0; i < inserts.length; i += 200) {
        this.check(await this.db.from('performances').insert(inserts.slice(i, i + 200)), 'putArtistPerformances');
      }
    }
  }

  // One delete per artist key and chunk of editions, so a merge stays within a Worker's subrequest limit.
  async deleteArtistPerformances(rows: Array<{ editionId: string; artistKey: string }>) {
    const byKey = new Map<string, string[]>();
    for (const r of rows) byKey.set(r.artistKey, [...(byKey.get(r.artistKey) ?? []), r.editionId]);
    for (const [artistKey, editionIds] of byKey) {
      for (let i = 0; i < editionIds.length; i += 200) {
        this.check(
          await this.db.from('performances').delete().eq('artist_key', artistKey).in('edition_id', editionIds.slice(i, i + 200)),
          'deleteArtistPerformances',
        );
      }
    }
  }

  async listUnresolvedArtists(limit: number) {
    const rows = this.check(
      await this.db.from('canonical_artists').select('*').is('resolved_at', null).limit(limit),
      'listUnresolvedArtists',
    );
    return (rows ?? []).map((r: any): ArtistIdentity => ({
      key: r.key,
      name: r.name,
      mbid: r.mbid ?? undefined,
      ...(r.alter_ego_of ? { alterEgoOf: r.alter_ego_of } : {}),
    }));
  }

  async runArtistCleanup(
    rows: ArtistCleanupRow[],
    opts: { dryRun: boolean; actor: string; reason: string },
  ): Promise<ArtistCleanupReport> {
    this.ownerGenres();

    // §6.3 cascade-delete protection (dry-run = false only): snapshot portraits for all
    // source and target keys of merge_duplicate / remap_set / rename rows before the RPC.
    const carryRows = !opts.dryRun
      ? rows.filter((r) => r.status === 'merge_duplicate' || r.status === 'remap_set' || r.status === 'rename')
      : [];

    const byKey = new Map<string, ArtistIdentity>();
    const byMbid = new Map<string, ArtistIdentity>();
    const byName = new Map<string, ArtistIdentity>();
    let beforePortraits: ArtistPortrait[] = [];

    if (carryRows.length > 0 && typeof (this.db as any)?.from === 'function') {
      const candidateKeys = new Set<string>();
      const candidateMbids = new Set<string>();
      for (const r of carryRows) {
        if (r.artistKey) candidateKeys.add(r.artistKey);
        const normArtist = normalizeName(r.artist);
        if (normArtist) candidateKeys.add(normArtist);
        if (r.canonicalTargetKey) candidateKeys.add(r.canonicalTargetKey);
        if (r.canonicalNewKey) candidateKeys.add(r.canonicalNewKey);
        const normCanonical = normalizeName(r.canonicalArtist);
        if (normCanonical) candidateKeys.add(normCanonical);
        if (r.mbid) candidateMbids.add(r.mbid);
        if (r.canonicalKey.startsWith('mbid:')) candidateMbids.add(r.canonicalKey.slice('mbid:'.length));
        if (r.canonicalKey.startsWith('artist:')) {
          const k = normalizeName(r.canonicalKey.slice('artist:'.length));
          if (k) candidateKeys.add(k);
        }
      }
      try {
        const foundArtists = candidateKeys.size > 0 ? await this.getArtists([...candidateKeys]) : [];
        for (const a of foundArtists) {
          byKey.set(a.key, a);
          if (a.mbid) byMbid.set(a.mbid, a);
          if (!byName.has(a.name)) byName.set(a.name, a);
        }
        const missingMbids = [...candidateMbids].filter((m) => !byMbid.has(m));
        for (let i = 0; i < missingMbids.length; i += 200) {
          const extra = this.check(
            await this.db.from('canonical_artists').select('*').in('mbid', missingMbids.slice(i, i + 200)),
            'runArtistCleanup snapshot artists by mbid',
          );
          for (const raw of (extra ?? []) as any[]) {
            const a = this.rowToArtist(raw);
            byKey.set(a.key, a);
            if (a.mbid) byMbid.set(a.mbid, a);
            if (!byName.has(a.name)) byName.set(a.name, a);
            candidateKeys.add(a.key);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/does not exist|schema cache|not a function/i.test(msg)) throw err;
      }
      beforePortraits = await this.safeSnapshotPortraits([...candidateKeys]);
    }

    const { data, error } = await this.db.rpc('canonical_artist_cleanup', {
      p_rows: rows,
      p_dry_run: opts.dryRun,
      p_actor: opts.actor,
      p_reason: opts.reason,
      p_owner_user_id: this.scope?.userId ?? null,
    });
    if (error) throw dbError(error, `Supabase runArtistCleanup failed (apply 0061_artist_cleanup.sql): ${error.message}`);
    const report = data as ArtistCleanupReport;

    if (!opts.dryRun && beforePortraits.length > 0 && carryRows.length > 0) {
      const failedLines = new Set((report?.failedResolutions ?? []).map((f) => f.line));
      const working = new Map<string, ArtistPortrait>(beforePortraits.map((p) => [p.artistKey, { ...p }]));
      const dirtyTargets = new Set<string>();

      const resolveSrcKey = (r: ArtistCleanupRow): string | undefined => {
        if (r.mbid && byMbid.has(r.mbid)) return byMbid.get(r.mbid)!.key;
        if (byName.has(r.artist)) return byName.get(r.artist)!.key;
        if (r.artistKey && byKey.has(r.artistKey)) return byKey.get(r.artistKey)!.key;
        return r.artistKey || normalizeName(r.artist) || undefined;
      };

      const resolveTargetKey = (r: ArtistCleanupRow): string | undefined => {
        if (r.status === 'rename') {
          return r.canonicalNewKey || normalizeName(r.canonicalArtist) || undefined;
        }
        if (r.canonicalKey.startsWith('mbid:')) {
          const mbid = r.canonicalKey.slice('mbid:'.length);
          if (byMbid.has(mbid)) return byMbid.get(mbid)!.key;
        }
        if (r.canonicalKey.startsWith('artist:')) {
          const rawName = r.canonicalKey.slice('artist:'.length);
          if (byName.has(rawName)) return byName.get(rawName)!.key;
          const norm = normalizeName(rawName);
          if (norm) return norm;
        }
        return r.canonicalTargetKey || undefined;
      };

      const sorted = [...carryRows].sort(
        (a, b) => ARTIST_CLEANUP_ORDER.indexOf(a.status) - ARTIST_CLEANUP_ORDER.indexOf(b.status) || a.line - b.line,
      );
      for (const r of sorted) {
        if (failedLines.has(r.line)) continue;
        const srcKey = resolveSrcKey(r);
        const tgtKey = resolveTargetKey(r);
        if (!srcKey || !tgtKey || srcKey === tgtKey) continue;
        const srcP = working.get(srcKey);
        const tgtP = working.get(tgtKey);
        const chosen = pickMergedPortrait(tgtKey, srcP, tgtP);
        working.delete(srcKey);
        if (chosen) {
          working.set(tgtKey, chosen);
          dirtyTargets.add(tgtKey);
        }
      }

      const toRestore = [...dirtyTargets]
        .map((k) => working.get(k))
        .filter((p): p is ArtistPortrait => Boolean(p));
      if (toRestore.length > 0) {
        await runReserved(() => this.upsertArtistPortraits(toRestore));
      }
    }

    return report;
  }
}
