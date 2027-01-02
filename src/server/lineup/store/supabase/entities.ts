import {
  type CanonicalHistoryEntry,
  type CanonicalHistoryPage,
  type CanonicalHistoryPageOptions,
  decodeCanonicalHistoryCursor,
  encodeCanonicalHistoryCursor,
  isCanonicalOperation,
  normalizeCanonicalHistoryLimit,
} from '../types';
import { dbError } from '../../budget';
import { CANONICAL_OPERATIONS, type Entity, type EntityAlias, type EntityKind, type EntityLink, type HistoryEntry } from '../../../entities/types';
import { checkLinks } from '../../../entities/integrity';
import { SupabaseRepoBase } from './shared';

export class SupabaseEntitiesRepo extends SupabaseRepoBase {
  // Entities (0020 / 0090) -----------------------------------------------

  // Personal entity records always live in user_entities* (legacy single-tenant
  // entities* tables were retired in migration 0090). Shared catalog organizations
  // live in public.organizations.
  private ent(shared: string) {
    return this.own(`user_${shared}`);
  }

  private isMissingOrganizationsTable(error: { code?: string; message?: string } | null | undefined): boolean {
    if (!error) return false;
    return error.code === '42P01' || error.code === 'PGRST205' || /relation .*organizations.* does not exist/i.test(error.message ?? '');
  }

  private async ensureOwnerStamp(): Promise<string | null> {
    if (this.scope) return this.scope.userId;
    return await this.ctx.ownerUserId();
  }

  private async stampPersonal<T extends Record<string, unknown>>(row: T): Promise<T> {
    if (this.scope) return this.stamp(row) as T;
    const ownerId = await this.ensureOwnerStamp();
    return (ownerId ? { ...row, user_id: ownerId } : row) as T;
  }

  private applyOwner<T>(q: T, ownerId: string | null): T {
    if (this.scope) return this.mine(q);
    return ownerId && typeof (q as any)?.eq === 'function' ? (q as any).eq('user_id', ownerId) : q;
  }

  // Every row of a table, a page at a time (PostgREST returns 1000 at most).
  private async all(shared: string, what: string, kind?: EntityKind): Promise<any[]> {
    const ownerId = await this.ensureOwnerStamp();
    const out: any[] = [];
    for (let from = 0; ; from += 1000) {
      const q = this.applyOwner(this.ent(shared).select('*'), ownerId);
      const rows = this.check(await (kind ? q.eq('kind', kind) : q).range(from, from + 999), what) ?? [];
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  }

  private async allOrganizations(): Promise<any[]> {
    const out: any[] = [];
    for (let from = 0; ; from += 1000) {
      const res = await this.db.from('organizations').select('*').order('id').range(from, from + 999);
      if (res.error) {
        if (this.isMissingOrganizationsTable(res.error)) {
          return this.all('entities', 'listEntities', 'organization');
        }
        throw dbError(res.error, `Supabase listOrganizations failed: ${res.error.message}`);
      }
      const rows = res.data ?? [];
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  }

  // An alias in user_entity_aliases is stored in companion_token.
  private get aliasCol() {
    return 'companion_token';
  }

  private orgFromRow(r: any): Entity {
    return {
      id: r.id,
      kind: 'organization',
      name: r.name,
      nameNormalized: r.name_normalized,
      attrs: r.attrs ?? {},
      mergedIntoId: r.merged_into_id ?? undefined,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private orgRow(e: Entity, aliases?: string[]) {
    return {
      id: e.id,
      name: e.name,
      name_normalized: e.nameNormalized,
      ...(aliases !== undefined ? { aliases } : {}),
      attrs: e.attrs ?? {},
      merged_into_id: e.mergedIntoId ?? null,
      created_at: e.createdAt,
      updated_at: e.updatedAt,
    };
  }

  private entityFromRow(r: any): Entity {
    return {
      id: r.id,
      kind: r.kind,
      name: r.name,
      nameNormalized: r.name_normalized,
      ...(r.name_encrypted ? { nameEncrypted: r.name_encrypted } : {}),
      attrs: r.attrs ?? {},
      mergedIntoId: r.merged_into_id ?? undefined,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private entityRow(e: Entity) {
    return this.stamp({
      id: e.id,
      kind: e.kind,
      name: e.name,
      name_normalized: e.nameNormalized,
      name_encrypted: e.nameEncrypted ?? null,
      attrs: e.attrs,
      merged_into_id: e.mergedIntoId ?? null,
      created_at: e.createdAt,
      updated_at: e.updatedAt,
    });
  }

  private aliasRow(a: EntityAlias) {
    return this.stamp({ entity_id: a.entityId, kind: a.kind, [this.aliasCol]: a.aliasNormalized });
  }

  private get entityConflict() {
    return 'user_id,id';
  }

  async listEntities(opts: { kind?: EntityKind } = {}) {
    if (opts.kind === 'organization') {
      const rows = await this.allOrganizations();
      return rows.map((r) => (r.kind ? this.entityFromRow(r) : this.orgFromRow(r)));
    }
    if (opts.kind) {
      return (await this.all('entities', 'listEntities', opts.kind)).map((r) => this.entityFromRow(r));
    }
    const [personalRows, orgRows] = await Promise.all([
      this.all('entities', 'listEntities'),
      this.allOrganizations(),
    ]);
    const byId = new Map<string, Entity>();
    for (const r of orgRows) {
      const e = r.kind ? this.entityFromRow(r) : this.orgFromRow(r);
      byId.set(e.id, e);
    }
    for (const r of personalRows) {
      const e = this.entityFromRow(r);
      if (!byId.has(e.id)) byId.set(e.id, e);
    }
    return [...byId.values()];
  }

  // Shared organizations live in public.organizations; personal records live in user_entities.
  async addEntities(list: Entity[]) {
    const unique = [...new Map(list.map((e) => [e.id, e])).values()];
    const orgs = unique.filter((e) => e.kind === 'organization');
    const personal = unique.filter((e) => e.kind !== 'organization');
    if (orgs.length) {
      if (this.scope && this.scope.role !== 'owner') throw new Error('Only the owner manages organizations.');
      const res = await this.db.from('organizations').upsert(orgs.map((e) => this.orgRow(e)), { onConflict: 'id', ignoreDuplicates: true });
      if (res.error) {
        if (this.isMissingOrganizationsTable(res.error)) {
          const fallback = await Promise.all(orgs.map((e) => this.stampPersonal(this.entityRow(e))));
          this.check(await this.ent('entities').upsert(fallback, { onConflict: this.entityConflict, ignoreDuplicates: true }), 'addEntities');
        } else {
          throw dbError(res.error, `Supabase addEntities (organizations) failed: ${res.error.message}`);
        }
      }
    }
    if (personal.length) {
      const rows = await Promise.all(personal.map((e) => this.stampPersonal(this.entityRow(e))));
      this.check(await this.ent('entities').upsert(rows, { onConflict: this.entityConflict, ignoreDuplicates: true }), 'addEntities');
    }
  }

  private orgAliasesFromRows(rows: any[]): EntityAlias[] {
    const out: EntityAlias[] = [];
    for (const r of rows) {
      if (Array.isArray(r.aliases)) {
        for (const a of r.aliases) {
          if (typeof a === 'string' && a.trim()) {
            out.push({ entityId: r.id, kind: 'organization', aliasNormalized: a });
          }
        }
      }
    }
    return out;
  }

  private async allOrganizationAliases(): Promise<{ data: any[]; error: any }> {
    const out: any[] = [];
    for (let from = 0; ; from += 1000) {
      const res = await this.db.from('organizations').select('id, aliases').order('id').range(from, from + 999);
      if (res.error) return { data: [], error: res.error };
      const rows = res.data ?? [];
      out.push(...rows);
      if (rows.length < 1000) return { data: out, error: null };
    }
  }

  async listEntityAliases(opts: { kind?: EntityKind } = {}) {
    if (opts.kind === 'organization') {
      const res = await this.allOrganizationAliases();
      if (res.error) {
        if (this.isMissingOrganizationsTable(res.error)) {
          return (await this.all('entity_aliases', 'listEntityAliases', 'organization')).map(
            (r): EntityAlias => ({ entityId: r.entity_id, kind: r.kind, aliasNormalized: r[this.aliasCol] }),
          );
        }
        throw dbError(res.error, `Supabase listEntityAliases (organizations) failed: ${res.error.message}`);
      }
      return this.orgAliasesFromRows(res.data ?? []);
    }
    if (opts.kind) {
      return (await this.all('entity_aliases', 'listEntityAliases', opts.kind)).map(
        (r): EntityAlias => ({ entityId: r.entity_id, kind: r.kind, aliasNormalized: r[this.aliasCol] }),
      );
    }
    const [personalRows, orgRes] = await Promise.all([
      this.all('entity_aliases', 'listEntityAliases'),
      this.allOrganizationAliases(),
    ]);
    const out = personalRows.map(
      (r): EntityAlias => ({ entityId: r.entity_id, kind: r.kind, aliasNormalized: r[this.aliasCol] }),
    );
    if (!orgRes.error) {
      out.push(...this.orgAliasesFromRows(orgRes.data ?? []));
    } else if (!this.isMissingOrganizationsTable(orgRes.error)) {
      throw dbError(orgRes.error, `Supabase listEntityAliases (organizations) failed: ${orgRes.error.message}`);
    }
    return out;
  }

  // unique (kind, alias) rejects an alias another record holds.
  async addEntityAliases(list: EntityAlias[]) {
    const unique = [...new Map(list.map((a) => [`${a.kind}\u0000${a.aliasNormalized}`, a])).values()];
    const orgAliases = unique.filter((a) => a.kind === 'organization');
    const personalAliases = unique.filter((a) => a.kind !== 'organization');
    if (orgAliases.length) {
      if (this.scope && this.scope.role !== 'owner') throw new Error('Only the owner manages organizations.');
      const byOrg = new Map<string, string[]>();
      for (const a of orgAliases) byOrg.set(a.entityId, [...(byOrg.get(a.entityId) ?? []), a.aliasNormalized]);
      for (const [orgId, add] of byOrg) {
        const cur = await this.db.from('organizations').select('aliases').eq('id', orgId).maybeSingle();
        if (cur.error) {
          if (this.isMissingOrganizationsTable(cur.error)) {
            const rows = await Promise.all(orgAliases.map((a) => this.stampPersonal(this.aliasRow(a))));
            this.check(await this.ent('entity_aliases').insert(rows), 'addEntityAliases');
            break;
          }
          throw dbError(cur.error, `Supabase addEntityAliases (organizations) failed: ${cur.error.message}`);
        }
        const merged = [...new Set([...((cur.data?.aliases as string[] | undefined) ?? []), ...add])];
        this.check(await this.db.from('organizations').update({ aliases: merged, updated_at: new Date().toISOString() }).eq('id', orgId), 'addEntityAliases (organizations)');
      }
    }
    if (personalAliases.length) {
      const existing = new Map((await this.listEntityAliases()).filter((a) => a.kind !== 'organization').map((a) => [`${a.kind}\u0000${a.aliasNormalized}`, a.entityId]));
      const fresh = personalAliases.filter((a) => {
        const held = existing.get(`${a.kind}\u0000${a.aliasNormalized}`);
        if (held && held !== a.entityId) throw new Error(`Supabase addEntityAliases failed: the ${a.kind} alias "${a.aliasNormalized}" already belongs to another record.`);
        return !held;
      });
      if (fresh.length) {
        const rows = await Promise.all(fresh.map((a) => this.stampPersonal(this.aliasRow(a))));
        this.check(await this.ent('entity_aliases').insert(rows), 'addEntityAliases');
      }
    }
  }

  async listEntityLinks() {
    return (await this.all('entity_links', 'listEntityLinks')).map(
      (r): EntityLink => ({ fromId: r.from_id, toId: r.to_id, role: r.role, createdAt: r.created_at }),
    );
  }

  // Postgres checks the ends exist and differ; which kinds may link how is
  // checked here, as in the file store.
  async addEntityLinks(list: EntityLink[]) {
    if (!list.length) return;
    const ids = [...new Set(list.flatMap((l) => [l.fromId, l.toId]))];
    const ownerId = await this.ensureOwnerStamp();
    const byId = new Map<string, Entity>();
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const rows = this.check(await this.applyOwner(this.ent('entities').select('*').in('id', chunk).limit(200), ownerId), 'addEntityLinks') ?? [];
      for (const r of rows as any[]) byId.set(r.id, this.entityFromRow(r));
    }
    const missingIds = ids.filter((id) => !byId.has(id));
    for (let i = 0; i < missingIds.length; i += 200) {
      const chunk = missingIds.slice(i, i + 200);
      const orgRes = await this.db.from('organizations').select('*').in('id', chunk).limit(200);
      if (!orgRes.error) {
        for (const r of orgRes.data ?? []) byId.set(r.id, this.orgFromRow(r));
      }
    }
    checkLinks(byId, list);
    const linkRows = await Promise.all(
      list.map((l) => this.stampPersonal({ from_id: l.fromId, to_id: l.toId, role: l.role, created_at: l.createdAt })),
    );
    this.check(
      await this.ent('entity_links').upsert(linkRows, { onConflict: 'user_id,from_id,to_id,role', ignoreDuplicates: true }),
      'addEntityLinks',
    );
  }

  // Merge targets first, so a record is never written merged into one
  // that is not there yet.
  async putEntities(list: Entity[]) {
    if (!list.length) return;
    const sorted = [...list].sort((a, b) => Number(Boolean(a.mergedIntoId)) - Number(Boolean(b.mergedIntoId)));
    const orgs = sorted.filter((e) => e.kind === 'organization');
    const personal = sorted.filter((e) => e.kind !== 'organization');
    if (orgs.length) {
      if (this.scope && this.scope.role !== 'owner') throw new Error('Only the owner manages organizations.');
      const res = await this.db.from('organizations').upsert(orgs.map((e) => this.orgRow(e)), { onConflict: 'id' });
      if (res.error) {
        if (this.isMissingOrganizationsTable(res.error)) {
          const fallback = await Promise.all(orgs.map((e) => this.stampPersonal(this.entityRow(e))));
          this.check(await this.ent('entities').upsert(fallback, { onConflict: this.entityConflict }), 'putEntities');
        } else {
          throw dbError(res.error, `Supabase putEntities (organizations) failed: ${res.error.message}`);
        }
      }
    }
    if (personal.length) {
      const rows = await Promise.all(personal.map((e) => this.stampPersonal(this.entityRow(e))));
      this.check(await this.ent('entities').upsert(rows, { onConflict: this.entityConflict }), 'putEntities');
    }
  }

  // Not one transaction: the delete and the insert are two requests. The
  // history entry written before them holds what to put back.
  async replaceEntityAliases(entityIds: string[], aliases: EntityAlias[]) {
    const orgIdSet = new Set<string>();
    for (let i = 0; i < entityIds.length; i += 200) {
      const chunk = entityIds.slice(i, i + 200);
      const orgRes = await this.db.from('organizations').select('id').in('id', chunk).limit(200);
      if (!orgRes.error) {
        for (const r of orgRes.data ?? []) orgIdSet.add((r as any).id as string);
      }
    }
    const orgEntityIds = entityIds.filter((id) => orgIdSet.has(id));
    const personalEntityIds = entityIds.filter((id) => !orgIdSet.has(id));
    const uniqueAliases = [...new Map(aliases.map((a) => [`${a.kind}\u0000${a.aliasNormalized}`, a])).values()];
    if (orgEntityIds.length && (!this.scope || this.scope.role === 'owner')) {
      const byOrg = new Map<string, string[]>();
      for (const id of orgEntityIds) byOrg.set(id, []);
      for (const a of uniqueAliases) {
        if (a.kind === 'organization' && orgIdSet.has(a.entityId)) {
          byOrg.set(a.entityId, [...(byOrg.get(a.entityId) ?? []), a.aliasNormalized]);
        }
      }
      for (const [orgId, list] of byOrg) {
        this.check(await this.db.from('organizations').update({ aliases: list, updated_at: new Date().toISOString() }).eq('id', orgId), 'replaceEntityAliases (organizations)');
      }
    }
    if (personalEntityIds.length) {
      const ownerId = await this.ensureOwnerStamp();
      this.check(await this.applyOwner(this.ent('entity_aliases').delete().in('entity_id', personalEntityIds), ownerId), 'replaceEntityAliases');
    }
    const personalAliases = uniqueAliases.filter((a) => a.kind !== 'organization');
    if (personalAliases.length) {
      const rows = await Promise.all(personalAliases.map((a) => this.stampPersonal(this.aliasRow(a))));
      this.check(await this.ent('entity_aliases').insert(rows), 'replaceEntityAliases');
    }
  }

  async replaceEntityLinks(entityIds: string[], links: EntityLink[]) {
    if (entityIds.length) {
      if (!entityIds.every((id) => /^[A-Za-z0-9_-]+$/.test(id))) throw new Error('Invalid entity id');
      const ids = entityIds.join(',');
      const ownerId = await this.ensureOwnerStamp();
      this.check(await this.applyOwner(this.ent('entity_links').delete().or(`from_id.in.(${ids}),to_id.in.(${ids})`), ownerId), 'replaceEntityLinks');
    }
    await this.addEntityLinks(links);
  }

  async deleteEntities(ids: string[]) {
    if (!ids.length) return;
    if (!this.scope) throw new Error('Records are only deleted from a member\'s own tables.');
    // Their aliases and links go with them (on delete cascade, 0020).
    this.check(await this.mine(this.ent('entities').delete().in('id', ids)), 'deleteEntities');
  }

  async deleteEntityHistory(ids: string[]) {
    if (ids.length) {
      const ownerId = await this.ensureOwnerStamp();
      this.check(await this.applyOwner(this.ent('entity_history').delete().in('id', ids), ownerId), 'deleteEntityHistory');
    }
  }

  async putEntityHistory(h: HistoryEntry) {
    const row = await this.stampPersonal({ id: h.id, operation: h.operation, manifest: h, created_at: h.createdAt, undone_at: h.undoneAt ?? null });
    this.check(
      await this.ent('entity_history').upsert(row, { onConflict: this.entityConflict }),
      'putEntityHistory',
    );
  }

  async getEntityHistory(id: string) {
    const ownerId = await this.ensureOwnerStamp();
    const r = this.check(await this.applyOwner(this.ent('entity_history').select('manifest').eq('id', id), ownerId).maybeSingle(), 'getEntityHistory');
    return r ? ((r as any).manifest as HistoryEntry) : null;
  }

  async listEntityHistory(limit: number) {
    const ownerId = await this.ensureOwnerStamp();
    const rows = this.check(
      await this.applyOwner(this.ent('entity_history').select('manifest'), ownerId).order('created_at', { ascending: false }).limit(limit),
      'listEntityHistory',
    );
    return (rows ?? []).map((r: any) => r.manifest as HistoryEntry);
  }

  // Canonical operations only, newest first. The operation filter and the keyset condition are
  // part of the same query as the limit, so the page is filled from canonical rows only. Named columns only.
  async listCanonicalHistoryPage(options: CanonicalHistoryPageOptions = {}): Promise<CanonicalHistoryPage> {
    const limit = normalizeCanonicalHistoryLimit(options.limit);
    const cursor = options.cursor == null ? null : decodeCanonicalHistoryCursor(options.cursor);
    const ownerId = await this.ensureOwnerStamp();
    let query: any = this.applyOwner(this.ent('entity_history').select('id, operation, created_at, undone_at, manifest'), ownerId)
      .in('operation', [...CANONICAL_OPERATIONS])
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });
    if (cursor) {
      // Strictly older than (created_at, id): the cursor's values passed the fixed-character checks in decodeCanonicalHistoryCursor.
      query = query.or(`created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`);
    }
    const rows = this.check(await query.limit(limit + 1), 'listCanonicalHistoryPage') ?? [];
    const list = rows as Array<{ id: string; operation: string; created_at: string; undone_at: string | null; manifest: unknown }>;
    const entries: CanonicalHistoryEntry[] = list.slice(0, limit).map((r) => {
      if (!isCanonicalOperation(r.operation)) throw new Error(`Supabase listCanonicalHistoryPage returned a non-canonical operation: ${r.operation}`);
      return {
        id: r.id,
        operation: r.operation,
        createdAt: r.created_at,
        ...(r.undone_at ? { undoneAt: r.undone_at } : {}),
        manifest: r.manifest,
      };
    });
    const last = entries[entries.length - 1];
    return {
      entries,
      nextCursor: list.length > limit && last ? encodeCanonicalHistoryCursor({ createdAt: last.createdAt, id: last.id }) : null,
    };
  }
}
