import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  ArtistIdentity,
  ArtistPortrait,
  BlocklistEntry,
  CanonicalVenue,
  Correction,
  Edition,
  EditionChange,
  EditionExternalId,
  EditionHeader,
  EditionInference,
  ExtractionExample,
  InferenceVote,
  LookupJob,
  PerformerClaim,
  QuotaUsage,
  ReviewQueueItem,
  SeriesRecord,
  SourceDocument,
  SourceStat,
  VenueAlias,
} from '../../types';
import type { LoggedEvent } from '../../../events/types';
import type { EmailImport } from '../../../events/email/types';
import type { ArtistGenres, GenreChange } from '../../../events/genres';
import type { GenreVocabChange, VocabGenre } from '../../../events/genreTypes';
import type { ArtistOrbit, ArtistOrbitChange } from '../../../events/artistOrbits';
import type { ActivityEntry } from '../../../events/activityLog';
import type { Entity, EntityAlias, EntityLink, HistoryEntry } from '../../../entities/types';
import type { SqlCanonicalEntry } from '../../../entities/canonicalManage';
import type { ArtistCleanupReport, ArtistCleanupRow } from '../../../entities/artistCleanupCsv';
import { emptyStatusCounts } from '../../../entities/artistCleanupCsv';
import type { ShareLink } from '../../../share/types';
import type { SeriesArtistRow, TourBatchRow, TourChangeRow, TourLinkRow } from '../../../tours/types';
import type { CachedResponse } from '../../responseCache';
import type { ActivityPageQuery, ActivityPageResult, AiCallRow, IngestTraceRow, LineupStore, UserScope } from '../types';
import { CanonicalStoreError } from '../types';

export type DocumentMeta = Omit<SourceDocument, 'body'>;

export interface FileState {
  tourBatches?: TourBatchRow[];
  tourLinks?: TourLinkRow[];
  seriesArtists?: SeriesArtistRow[];
  tourChanges?: TourChangeRow[];
  jobs: Record<string, LookupJob>;
  documents: Record<string, DocumentMeta>;
  claims: PerformerClaim[];
  series: Record<string, SeriesRecord>;
  editions: Record<string, Edition>;
  quota: Record<string, QuotaUsage>;
  aliases: Record<string, string>;
  blocklist: BlocklistEntry[];
  sourceStats: SourceStat[];
  corrections: Correction[];
  examples: ExtractionExample[];
  events: Record<string, LoggedEvent>;
  imports: Record<string, EmailImport>;
  settings?: Record<string, unknown>;
  artists: Record<string, ArtistIdentity>;
  artistPortraits?: Record<string, ArtistPortrait>;
  artistIdCollisions?: { artistKey: string; otherKey: string; mbid: string }[];
  artistNotSame?: [string, string][];
  artistGenres?: Record<string, ArtistGenres>;
  genreChanges?: GenreChange[];
  genreVocab?: Record<string, VocabGenre>;
  genreVocabChanges?: GenreVocabChange[];
  artistOrbits?: Record<string, ArtistOrbit>;
  artistOrbitChanges?: ArtistOrbitChange[];
  entities?: Record<string, Entity>;
  entityAliases?: EntityAlias[];
  entityLinks?: EntityLink[];
  entityHistory?: Record<string, HistoryEntry>;
  activity?: Array<ActivityEntry & { userId: string | null }>;
  userGenres?: Record<string, Record<string, ArtistGenres>>;
  userEntities?: Record<string, Pick<FileState, 'entities' | 'entityAliases' | 'entityLinks' | 'entityHistory'>>;
  shareLinks?: Record<string, ShareLink>;
  responseCache?: Record<string, CachedResponse>;
  aiCalls?: AiCallRow[];
  ingestTraces?: IngestTraceRow[];
  venues?: Record<string, CanonicalVenue>;
  venueAliases?: Array<VenueAlias>;
  editionExternalIds?: EditionExternalId[];
  editionChanges?: EditionChange[];
  editionInferences?: EditionInference[];
  inferenceVotes?: InferenceVote[];
  reviewQueue?: ReviewQueueItem[];
  owners?: Record<string, string>;
  userSettings?: Record<string, Record<string, unknown>>;
  canonicalChanges?: Record<string, { entry: SqlCanonicalEntry; undoneAt?: string; beforePortraits?: ArtistPortrait[] }>;
}

export function emptyState(): FileState {
  return {
    jobs: {},
    documents: {},
    claims: [],
    series: {},
    editions: {},
    quota: {},
    aliases: {},
    blocklist: [],
    sourceStats: [],
    corrections: [],
    examples: [],
    events: {},
    imports: {},
    artists: {},
  };
}

export const clone = <T>(v: T): T => structuredClone(v);
export const has = (map: object, key: string): boolean => Object.prototype.hasOwnProperty.call(map, key);
export const lookup = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && has(map, key) ? map[key] : undefined);

export function ownerOnly(scope: UserScope): void {
  if (scope.role !== 'owner') throw new CanonicalStoreError('forbidden', 'Only the owner can do this.');
}

export class FileStoreContext {
  state: FileState | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private canonicalChain: Promise<unknown> = Promise.resolve();

  constructor(readonly dir: string) {}

  get statePath(): string {
    return path.join(this.dir, 'lineup-store.json');
  }

  docPath(id: string): string {
    return path.join(this.dir, 'documents', `${id}.txt`);
  }

  async load(): Promise<FileState> {
    if (this.state) return this.state;
    try {
      const raw = await fs.readFile(this.statePath, 'utf8');
      this.state = { ...emptyState(), ...JSON.parse(raw) };
    } catch {
      this.state = emptyState();
    }
    return this.state!;
  }

  async save(): Promise<void> {
    const snapshot = JSON.stringify(this.state);
    this.writeChain = this.writeChain.then(async () => {
      await fs.mkdir(this.dir, { recursive: true });
      const tmp = `${this.statePath}.tmp`;
      await fs.writeFile(tmp, snapshot);
      await fs.rename(tmp, this.statePath);
    });
    return this.writeChain;
  }

  async ownersState(): Promise<{ owners: Record<string, string>; userSettings: Record<string, Record<string, unknown>> }> {
    const state = await this.load();
    state.owners ??= {};
    state.userSettings ??= {};
    return { owners: state.owners, userSettings: state.userSettings };
  }

  async saveOwners(): Promise<void> {
    await this.save();
  }

  // The entity tables of one member (Supabase: user_entities and friends), or
  // of the single-owner app (the state itself) when uid is undefined.
  holder(state: FileState, uid?: string): Pick<FileState, 'entities' | 'entityAliases' | 'entityLinks' | 'entityHistory'> {
    if (!uid) return state;
    state.userEntities ??= {};
    return (state.userEntities[uid] ??= {});
  }

  // One canonical call at a time per store instance: each waits for the one before it to finish.
  serializeCanonical<T>(run: () => Promise<T>): Promise<T> {
    const next = this.canonicalChain.then(run);
    this.canonicalChain = next.catch(() => undefined);
    return next;
  }

  // Runs the writes on the in-memory state and saves once. If anything throws, the state from before the call is put back.
  async mutateCanonical(state: FileState, run: () => void): Promise<void> {
    const snapshot = clone(state);
    try {
      run();
      await this.save();
    } catch (err) {
      this.state = snapshot;
      throw err;
    }
  }

  normalizeSeriesRecord(s: SeriesRecord): SeriesRecord {
    // No type stays empty: a series is never typed festival by default (series type fix).
    const out: SeriesRecord = clone(s);
    if (s.kind === 'tour' || s.kind === 'festival') out.kind = s.kind;
    else delete out.kind;
    if (out.kind === 'tour') {
      delete out.city;
      delete out.region;
      delete out.country;
    }
    return out;
  }

  enrichEdition(state: FileState, ed: Edition): Edition {
    const out = clone(ed);
    if (out.seriesSlug) {
      const rawSeries = state.series[out.seriesSlug];
      if (rawSeries) {
        const s = this.normalizeSeriesRecord(rawSeries);
        out.seriesName = s.name;
        if (s.brand !== undefined) out.seriesBrand = s.brand;
        else delete out.seriesBrand;
        if (s.brandId !== undefined) out.seriesBrandId = s.brandId;
        else delete out.seriesBrandId;
        if (s.artistKeys?.length) out.seriesArtistKeys = clone(s.artistKeys);
        else delete out.seriesArtistKeys;
        const resolvedLogoKey = s.logoKey || s.brandLogoKey || undefined;
        if (resolvedLogoKey) {
          const fromSeries = Boolean(s.logoKey);
          out.logoKey = resolvedLogoKey;
          const w = fromSeries ? s.logoWidth : s.brandLogoWidth;
          const h = fromSeries ? s.logoHeight : s.brandLogoHeight;
          const t = fromSeries ? s.logoTreatment : s.brandLogoTreatment;
          if (typeof w === 'number') out.logoWidth = w;
          else delete out.logoWidth;
          if (typeof h === 'number') out.logoHeight = h;
          else delete out.logoHeight;
          out.logoTreatment = t ?? 'full_color';
        } else {
          delete out.logoKey;
          delete out.logoWidth;
          delete out.logoHeight;
          delete out.logoTreatment;
        }
        if (s.qualifier !== undefined) out.seriesQualifier = s.qualifier;
        else delete out.seriesQualifier;
        if (s.aliases?.length) out.seriesAliases = clone(s.aliases);
        else delete out.seriesAliases;
        out.seriesKind = s.kind;
        if (s.kind !== 'tour') {
          if (s.city !== undefined) out.seriesCity = s.city;
          else delete out.seriesCity;
          if (s.region !== undefined) out.seriesRegion = s.region;
          else delete out.seriesRegion;
          if (s.country !== undefined) out.seriesCountry = s.country;
          else delete out.seriesCountry;
        } else {
          delete out.seriesCity;
          delete out.seriesRegion;
          delete out.seriesCountry;
        }
      }
    }
    return out;
  }

  toEditionHeader(state: FileState, ed: Edition): EditionHeader {
    const { performances: _perfs, ...header } = this.enrichEdition(state, ed);
    return header;
  }
}

export abstract class FileRepoBase {
  constructor(protected readonly ctx: FileStoreContext) {}

  protected get state(): FileState | null {
    return this.ctx.state;
  }

  protected set state(value: FileState | null) {
    this.ctx.state = value;
  }

  protected load(): Promise<FileState> {
    return this.ctx.load();
  }

  protected save(): Promise<void> {
    return this.ctx.save();
  }

  protected docPath(id: string): string {
    return this.ctx.docPath(id);
  }

  protected ownersState() {
    return this.ctx.ownersState();
  }

  protected holder(state: FileState, uid?: string) {
    return this.ctx.holder(state, uid);
  }

  protected serializeCanonical<T>(run: () => Promise<T>): Promise<T> {
    return this.ctx.serializeCanonical(run);
  }

  protected mutateCanonical(state: FileState, run: () => void): Promise<void> {
    return this.ctx.mutateCanonical(state, run);
  }

  protected normalizeSeriesRecord(s: SeriesRecord): SeriesRecord {
    return this.ctx.normalizeSeriesRecord(s);
  }

  protected enrichEdition(state: FileState, ed: Edition): Edition {
    return this.ctx.enrichEdition(state, ed);
  }

  protected toEditionHeader(state: FileState, ed: Edition): EditionHeader {
    return this.ctx.toEditionHeader(state, ed);
  }
}

type Table = 'job' | 'event' | 'import' | 'share';

export interface ScopedFileStoreBase extends LineupStore {
  findJobs: NonNullable<LineupStore['findJobs']>;
  listArtistGenresByKeys: NonNullable<LineupStore['listArtistGenresByKeys']>;
  ownersState(): Promise<{ owners: Record<string, string>; userSettings: Record<string, Record<string, unknown>> }>;
  saveOwners(): Promise<void>;
  putEventsFor(uid: string | undefined, events: LoggedEvent[]): Promise<void>;
  deleteEventFor(uid: string | undefined, id: string): Promise<void>;
  restoreEventFor(uid: string | undefined, id: string): Promise<boolean>;
  eraseDeletedEventFor(uid: string | undefined, id: string): Promise<boolean>;
  listActivityFor(uid: string | undefined, limit: number): Promise<Array<ActivityEntry & { userId: string | null }>>;
  listActivityPageFor(uid: string | undefined, query: ActivityPageQuery): Promise<ActivityPageResult>;
  memberGenres(uid: string): Promise<Record<string, ArtistGenres>>;
  saveMemberGenres(): Promise<void>;
  runArtistCleanup(rows: ArtistCleanupRow[], opts: { dryRun: boolean; actor: string; reason: string }, ownerUserId?: string): Promise<ArtistCleanupReport>;
  listEntitiesFor(uid: string | undefined): Promise<Entity[]>;
  addEntitiesFor(uid: string | undefined, entities: Entity[]): Promise<void>;
  listEntityAliasesFor(uid: string | undefined): Promise<EntityAlias[]>;
  addEntityAliasesFor(uid: string | undefined, aliases: EntityAlias[]): Promise<void>;
  listEntityLinksFor(uid: string | undefined): Promise<EntityLink[]>;
  addEntityLinksFor(uid: string | undefined, links: EntityLink[]): Promise<void>;
  putEntitiesFor(uid: string | undefined, entities: Entity[]): Promise<void>;
  replaceEntityAliasesFor(uid: string | undefined, entityIds: string[], aliases: EntityAlias[]): Promise<void>;
  replaceEntityLinksFor(uid: string | undefined, entityIds: string[], links: EntityLink[]): Promise<void>;
  deleteEntitiesFor(uid: string | undefined, ids: string[]): Promise<void>;
  deleteEntityHistoryFor(uid: string | undefined, ids: string[]): Promise<void>;
  putEntityHistoryFor(uid: string | undefined, entry: HistoryEntry): Promise<void>;
  getEntityHistoryFor(uid: string | undefined, id: string): Promise<HistoryEntry | null>;
  listEntityHistoryFor(uid: string | undefined, limit: number): Promise<HistoryEntry[]>;
}

// One member's view of the file store, behaving like the Supabase store
// with row level security: other members' rows are invisible, and writing
// over one is refused (an upsert that hits another member's id fails).
export function scopedFileStore(base: ScopedFileStoreBase, scope: UserScope): LineupStore {
  const mine = async (table: Table, id: string) => {
    const owner = (await base.ownersState()).owners[`${table}:${id}`];
    return owner ? owner === scope.userId : scope.role === 'owner';
  };
  const claim = async (table: Table, ids: string[]) => {
    const { owners } = await base.ownersState();
    for (const id of ids) {
      const owner = owners[`${table}:${id}`];
      if (owner ? owner !== scope.userId : scope.role !== 'owner' && (await exists(table, id))) {
        throw new Error(`File ${table} write refused: row ${id} belongs to another member.`);
      }
    }
    for (const id of ids) owners[`${table}:${id}`] = scope.userId;
  };
  const exists = async (table: Table, id: string) =>
    table === 'job' ? Boolean(await base.getJob(id)) : table === 'event' ? Boolean(await base.getEvent(id)) : table === 'import' ? (await base.listImports()).some((r) => r.id === id) : (await base.listShareLinks()).some((l) => l.id === id);
  const keep = async <T extends { id: string }>(table: Table, rows: T[]) => {
    const out: T[] = [];
    for (const r of rows) if (await mine(table, r.id)) out.push(r);
    return out;
  };
  const overrides: Partial<LineupStore> = {
    // Canonical artist changes are owner only (migration 0037 checks the owner inside each function).
    async canonicalArtistFingerprint(entry) {
      ownerOnly(scope);
      return base.canonicalArtistFingerprint(entry);
    },
    async applyCanonicalArtistChange(entry, fingerprint) {
      ownerOnly(scope);
      return base.applyCanonicalArtistChange(entry, fingerprint);
    },
    async undoCanonicalArtistChange(historyId) {
      ownerOnly(scope);
      return base.undoCanonicalArtistChange(historyId);
    },
    async listCanonicalHistoryPage(options) {
      ownerOnly(scope);
      return base.listCanonicalHistoryPage(options);
    },
    async createJob(job) {
      await claim('job', [job.id]);
      await base.createJob({ ...job, userId: scope.userId });
    },
    async updateJob(job) {
      await claim('job', [job.id]);
      await base.updateJob({ ...job, userId: scope.userId });
    },
    async getJob(id) {
      return (await mine('job', id)) ? base.getJob(id) : null;
    },
    async listJobs(limit) {
      return (await keep('job', await base.listJobs(Number.MAX_SAFE_INTEGER))).slice(0, limit);
    },
    async listCanonicalJobs(limit) {
      return (await keep('job', await base.listCanonicalJobs(Number.MAX_SAFE_INTEGER))).slice(0, limit);
    },
    async findJobs(q) {
      return (await keep('job', await base.findJobs({ ...q, limit: Number.MAX_SAFE_INTEGER }))).slice(0, q.limit);
    },
    async getJobs(ids) {
      return keep('job', await base.getJobs(ids));
    },
    async putEvent(event) {
      await claim('event', [event.id]);
      await base.putEventsFor(scope.userId, [event]);
    },
    async putEvents(events) {
      await claim('event', events.map((e) => e.id));
      await base.putEventsFor(scope.userId, events);
    },
    // A member reads the shared genres plus their own additions (source 'added'), and writes only those.
    // Shared writes, the change log and the seen-act list are owner and system only.
    ...(scope.role === 'owner'
      ? {
          runArtistCleanup: (rows: ArtistCleanupRow[], opts: { dryRun: boolean; actor: string; reason: string }) =>
            base.runArtistCleanup(rows, opts, scope.userId),
        }
      : {
          async listArtistGenres() {
            const own = Object.values(await base.memberGenres(scope.userId)).map((r): ArtistGenres => ({ ...clone(r), source: 'added' }));
            return [...(await base.listArtistGenres()), ...own];
          },
          async listArtistGenresByKeys(keys: string[]) {
            const want = new Set(keys);
            if (!want.size) return [];
            const own = Object.values(await base.memberGenres(scope.userId))
              .filter((r) => want.has(r.key))
              .map((r): ArtistGenres => ({ ...clone(r), source: 'added' }));
            const shared = await base.listArtistGenresByKeys(keys);
            return [...shared, ...own];
          },
          async putArtistGenres(rows: ArtistGenres[]) {
            // 'you' is still accepted from callers that have not moved to 'added'.
            if (rows.some((r) => r.source !== 'added' && r.source !== 'you')) throw new Error('A member can only keep genres they set themselves.');
            const own = await base.memberGenres(scope.userId);
            for (const r of rows) own[r.key] = { ...clone(r), source: 'added' };
            await base.saveMemberGenres();
          },
          async deleteArtistGenres(key: string, source: ArtistGenres['source']) {
            if (source !== 'added' && source !== 'you') return;
            delete (await base.memberGenres(scope.userId))[key];
            await base.saveMemberGenres();
          },
          async writeArtistGenres() {
            ownerOnly(scope);
            return [];
          },
          async listGenreChanges() {
            ownerOnly(scope);
            return [];
          },
          async markGenreChangesUndone() {
            ownerOnly(scope);
          },
          async listSeenActNames() {
            ownerOnly(scope);
            return [];
          },
          async runArtistCleanup() {
            ownerOnly(scope);
            return {
              dryRun: true,
              counts: emptyStatusCounts(),
              totalRows: 0,
              performancesMigrated: 0,
              performancesDeduped: 0,
              newArtistsInserted: 0,
              parentStubsInserted: 0,
              ownerEventsUpdated: 0,
              failedResolutions: [],
              assertions: { remainingDeprecatedActive: 0, orphanedPerformances: 0, missingBlocklistEntries: 0 },
            };
          },
          async writeGenreVocabulary(): Promise<GenreVocabChange> {
            ownerOnly(scope);
            throw new Error('unreachable');
          },
          async listGenreVocabChanges() {
            ownerOnly(scope);
            return [];
          },
          async markGenreVocabChangesUndone() {
            ownerOnly(scope);
          },
          async listArtistOrbits() {
            return base.listArtistOrbits();
          },
          async writeArtistOrbits() {
            ownerOnly(scope);
            throw new Error('unreachable');
          },
          async listOrbitChanges() {
            ownerOnly(scope);
            return [];
          },
          async undoOrbitChange() {
            ownerOnly(scope);
            throw new Error('unreachable');
          },
          async upsertArtistPortrait() {
            ownerOnly(scope);
          },
          async upsertArtistPortraits() {
            ownerOnly(scope);
          },
          async deleteArtistPortrait() {
            ownerOnly(scope);
          },
        }),
    // Each member has their own records (user_entities and friends in Supabase).
    listEntities: () => base.listEntitiesFor(scope.userId),
    addEntities: (list) => base.addEntitiesFor(scope.userId, list),
    listEntityAliases: () => base.listEntityAliasesFor(scope.userId),
    addEntityAliases: (list) => base.addEntityAliasesFor(scope.userId, list),
    listEntityLinks: () => base.listEntityLinksFor(scope.userId),
    addEntityLinks: (list) => base.addEntityLinksFor(scope.userId, list),
    putEntities: (list) => base.putEntitiesFor(scope.userId, list),
    replaceEntityAliases: (ids, list) => base.replaceEntityAliasesFor(scope.userId, ids, list),
    replaceEntityLinks: (ids, list) => base.replaceEntityLinksFor(scope.userId, ids, list),
    deleteEntities: (ids) => base.deleteEntitiesFor(scope.userId, ids),
    deleteEntityHistory: (ids) => base.deleteEntityHistoryFor(scope.userId, ids),
    putEntityHistory: (entry) => base.putEntityHistoryFor(scope.userId, entry),
    getEntityHistory: (id) => base.getEntityHistoryFor(scope.userId, id),
    listEntityHistory: (limit) => base.listEntityHistoryFor(scope.userId, limit),
    async getEvent(id) {
      return (await mine('event', id)) ? base.getEvent(id) : null;
    },
    async listEvents() {
      return keep('event', await base.listEvents());
    },
    listSeenArtistNames: async () => {
      const myEvents = await keep('event', await base.listEvents());
      return myEvents
        .filter((e) => !e.deletedAt)
        .flatMap((e) => (e.seen ?? []).map((a) => a?.name).filter((n): n is string => typeof n === 'string' && Boolean(n.trim())).map((n) => n.trim()));
    },
    async deleteEvent(id) {
      if (await mine('event', id)) await base.deleteEventFor(scope.userId, id);
    },
    async restoreEvent(id) {
      return (await mine('event', id)) ? base.restoreEventFor(scope.userId, id) : false;
    },
    async eraseDeletedEvent(id) {
      return (await mine('event', id)) ? base.eraseDeletedEventFor(scope.userId, id) : false;
    },
    async emptyTrash() {
      const ids = (await base.listDeletedEvents()).map((e) => e.id);
      let removed = 0;
      for (const id of ids) if ((await mine('event', id)) && (await base.eraseDeletedEventFor(scope.userId, id))) removed++;
      return removed;
    },
    async listDeletedEvents() {
      return keep('event', await base.listDeletedEvents());
    },
    // Only the nightly job purges, across every member. A member's own scope never erases anyone's trash.
    async purgeDeletedEvents() {
      return 0;
    },
    async listActivity(limit) {
      return base.listActivityFor(scope.userId, limit);
    },
    async listActivityPage(query) {
      return base.listActivityPageFor(scope.userId, query);
    },
    async purgeActivity() {
      return 0;
    },
    async listImports() {
      return keep('import', await base.listImports());
    },
    async putImports(rows) {
      await claim('import', rows.map((r) => r.id));
      await base.putImports(rows);
    },
    async listShareLinks() {
      return keep('share', await base.listShareLinks());
    },
    async getShareLinkByHash(codeHash) {
      const link = await base.getShareLinkByHash(codeHash);
      return link && (await mine('share', link.id)) ? link : null;
    },
    async putShareLink(link) {
      await claim('share', [link.id]);
      await base.putShareLink({ ...link, userId: scope.userId });
    },
    async listShareEvents() {
      const ids = new Set((await keep('event', await base.listEvents())).map((e) => e.id));
      return (await base.listShareEvents()).filter((e) => ids.has(e.id));
    },
    async getSetting<T>(key: string) {
      const own = (await base.ownersState()).userSettings[scope.userId]?.[key];
      if (own !== undefined) return clone(own as T);
      return scope.role === 'owner' ? base.getSetting<T>(key) : null;
    },
    async putSetting<T>(key: string, data: T) {
      const { userSettings } = await base.ownersState();
      userSettings[scope.userId] = { ...userSettings[scope.userId], [key]: clone(data) };
      await base.saveOwners();
    },
    forUser(next) {
      return scopedFileStore(base, next);
    },
  };
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop in overrides) return (overrides as any)[prop];
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as LineupStore;
}
