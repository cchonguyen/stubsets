// Festivals import commit (docs/specs/festivals-import.md, "Fill empty only, and conflicts", "Verified",
// "Undo this import"). The owner only. One call commits one chunk of at most 10 file lines into one batch:
// the file is read again and the dry run re-run, so a client cannot commit what the preview would not allow.
// Organizations, brands and series the file names are created or filled first, then each group's rows go through
// the festival-mode tour commit (writeEdition, Verified). Everything written is logged in the batch for undo.
// Re-running a chunk adds nothing: what it made is matched as existing the second time.
import { createHash, randomUUID } from 'node:crypto';
import type { Edition } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import type { BrandStore } from '../brands/store';
import { normalizeName } from '../lineup/normalizeName';
import { seriesSlugFor } from '../lineup/text';
import { writeEdition } from '../canon/editions';
import type { Entity } from '../entities/types';
import { runReserved } from '../lineup/budget';
import { parseTourCsv, type TourRow } from '../tours/csv';
import { actNamesOf, saveCatalogFor, type DryRunResult } from '../tours/dryRun';
import { commitTourChunk, isBudgetError, type CommitDecisions, type CommitSkip } from '../tours/commit';
import { groupFestivalRows } from './group';
import { dryRunFestivals, type EditionConflict, type FestivalGroupResult } from './dryRun';
import type { FestivalConflict, ResolvedRef } from './match';
import type { FestivalImportStore, NewImportChange } from './store';

export const MAX_FESTIVAL_CHUNK_ROWS = 10;

export type FestivalDecisions = {
  // Conflicts where the owner ticked the file value, by conflictKey. Unticked conflicts keep the archive value.
  ticks?: string[];
  // The owner's pick when more than one edition fits, keyed by file line.
  picks?: Record<number, string>;
  // "Same event?" answers, keyed by file line: an edition id, or "new".
  sameEvent?: Record<number, string>;
  // An edition of another series: move it into the festival, or leave it (link only).
  moves?: Record<number, 'move' | 'link'>;
  names?: CommitDecisions['names'];
};

export type FestivalCommitInput = {
  store: LineupStore;
  // The shared records organizers are read from and created in (brands.organization_id points there). Defaults to
  // `store`. When it differs, a new organizer is also added to `store` so the owner's Manage lists it.
  organizations?: LineupStore;
  brands: BrandStore;
  log: FestivalImportStore;
  actor: string;
  // Null starts a new batch; later chunks of the same file send the id back.
  batchId: string | null;
  filename: string | null;
  csv: string;
  lines: number[];
  decisions: FestivalDecisions;
  now: string;
  newId: () => string;
};

export type FestivalCommitSummary = {
  batchId: string;
  committedLines: number[];
  // Lines this round did not reach before the request budget ran short. Send them again with the same batchId.
  pendingLines: number[];
  skipped: CommitSkip[];
  // Ticked values that changed in the archive since the preview, left as they are.
  kept: string[];
  counts: {
    organizationsCreated: number;
    brandsCreated: number;
    seriesCreated: number;
    fills: number;
    ticks: number;
    editionsCreated: number;
    editionsEnriched: number;
    artistsCreated: number;
  };
};

export class FestivalCommitError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

// The key a tick names. Series and brand conflicts by their record, edition conflicts by edition and field.
export function conflictKey(c: FestivalConflict | EditionConflict): string {
  if ('field' in c) return `edition|${c.editionId}|${c.field}`;
  if (c.kind === 'series_brand') return `series_brand|${c.slug}`;
  return `brand_organizer|${c.brandId}`;
}

// A stable uuid for the tour log batch of one group, so each group keeps its own tour batch row.
function groupBatchId(batchId: string, groupKey: string): string {
  const h = createHash('sha256').update(`${batchId}|${groupKey}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const blank = (v: string | null | undefined) => v === null || v === undefined || v.trim() === '';

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export async function commitFestivalsChunk(input: FestivalCommitInput): Promise<FestivalCommitSummary> {
  const { store, brands, log, actor, now } = input;
  if (input.lines.length === 0) throw new FestivalCommitError('Name the rows to save.');
  if (input.lines.length > MAX_FESTIVAL_CHUNK_ROWS) {
    throw new FestivalCommitError(`Save at most ${MAX_FESTIVAL_CHUNK_ROWS} rows per request.`);
  }

  let batchId = input.batchId;
  if (batchId) {
    const batch = await log.getBatch(batchId);
    if (!batch) throw new FestivalCommitError('That import was not found.', 404);
    if (batch.undoneAt) throw new FestivalCommitError('That import was undone. Start a new one.', 409);
  } else {
    const parsedAll = parseTourCsv(input.csv, undefined, 'festival');
    const batch = await log.createBatch({ actor, filename: input.filename, rowCount: parsedAll.rows.length });
    batchId = batch.id;
  }
  const reason = `Festivals import ${batchId}`;

  const wanted = new Set(input.lines);
  const parsed = parseTourCsv(input.csv, undefined, 'festival');
  // Only the artists this chunk's rows name: the whole catalog cost more CPU than a free-plan request allows.
  const tourCatalog = await saveCatalogFor(store, actNamesOf(parsed.rows.filter((r) => wanted.has(r.line))));
  const orgStore = input.organizations ?? store;
  const dry = await dryRunFestivals(store, brands, input.csv, {
    skipVenueCheck: true,
    onlyLines: wanted,
    tourCatalog,
    organizations: orgStore,
  });
  const fileGroups = new Map(groupFestivalRows(parsed.rows).map((g) => [g.key, g] as const));
  const rowByLine = new Map<number, TourRow>(parsed.rows.map((r) => [r.line, r] as const));
  const ticks = new Set(input.decisions.ticks ?? []);

  const counts: FestivalCommitSummary['counts'] = {
    organizationsCreated: 0,
    brandsCreated: 0,
    seriesCreated: 0,
    fills: 0,
    ticks: 0,
    editionsCreated: 0,
    editionsEnriched: 0,
    artistsCreated: 0,
  };
  const committedLines: number[] = [];
  const pendingLines: number[] = [];
  const skipped: CommitSkip[] = [];
  const kept: string[] = [];

  for (const e of dry.invalid) if (wanted.has(e.line)) skipped.push({ line: e.line, reason: e.reason });

  // Records made in this round, by normalized name, so two groups naming one organizer or brand share it.
  const madeOrgs = new Map<string, string>();
  const madeBrands = new Map<string, string>();

  const record = async (changes: NewImportChange[]) => {
    if (changes.length === 0) return;
    // The writes are already saved, so their log rows may use the request budget's reserve.
    await runReserved(() => log.appendChanges(batchId as string, changes));
  };

  const orgId = async (ref: ResolvedRef | null, changes: NewImportChange[]): Promise<string | null> => {
    if (!ref) return null;
    if (ref.kind === 'existing') return ref.id;
    const key = normalizeName(ref.name);
    const made = madeOrgs.get(key);
    if (made) return made;
    // Written directly into shared organizations: the dry run already found no organizer of this name,
    // and the Manage helper reads every record and event first (Worker subrequest limit).
    const entity: Entity = { id: randomUUID(), kind: 'organization', name: ref.name, nameNormalized: key, attrs: {}, createdAt: now, updatedAt: now };
    await orgStore.addEntities([entity]);
    madeOrgs.set(key, entity.id);
    counts.organizationsCreated++;
    changes.push({ tableName: 'organizations', rowKey: { id: entity.id }, action: 'created', oldValue: null, newValue: { name: entity.name }, editionChangeId: null });
    return entity.id;
  };

  // Every organizer's id, in order, creating new ones; one record per id.
  const orgIds = async (refs: readonly ResolvedRef[], changes: NewImportChange[]): Promise<string[]> => {
    const out: string[] = [];
    for (const ref of refs) {
      const id = await orgId(ref, changes);
      if (id && !out.includes(id)) out.push(id);
    }
    return out;
  };

  const brandId = async (ref: ResolvedRef | null, changes: NewImportChange[]): Promise<string | null> => {
    if (!ref) return null;
    if (ref.kind === 'existing') return ref.id;
    const key = normalizeName(ref.name);
    const made = madeBrands.get(key);
    if (made) return made;
    const planned = dry.newBrands.find((b) => normalizeName(b.name) === key);
    const organizationIds = await orgIds(planned?.organizers ?? [], changes);
    const id = input.newId();
    await brands.saveBrand({ id, name: ref.name, aliases: [], organizationIds });
    madeBrands.set(key, id);
    counts.brandsCreated++;
    changes.push({ tableName: 'brands', rowKey: { id }, action: 'created', oldValue: null, newValue: { name: ref.name, organizationIds }, editionChangeId: null });
    return id;
  };

  let out = false;
  for (const group of dry.groups) {
    const fileGroup = fileGroups.get(group.key);
    const lines = (fileGroup?.rows ?? []).map((r) => r.line).filter((l) => wanted.has(l));
    if (lines.length === 0) continue;
    if (group.skipped) {
      for (const l of lines) skipped.push({ line: l, reason: 'More than one series fits this festival. Pick one first.' });
      continue;
    }
    if (out) {
      pendingLines.push(...lines);
      continue;
    }
    const changes: NewImportChange[] = [];
    try {
      const slug = await ensureSeries(group, fileGroup?.region ?? '', fileGroup?.country ?? '', changes);
      if (!slug) {
        for (const l of lines) skipped.push({ line: l, reason: `The name "${group.seriesName}" is taken by another series.` });
        await record(changes);
        continue;
      }
      await applyFills(group, changes);
      await applyTicks(group, wanted, changes);
      await record(changes);
      changes.length = 0;

      const groupDry: DryRunResult = {
        rows: group.rows,
        counts: group.counts,
        nameChecks: [],
        newArtists: group.newArtists,
        newVenues: group.newVenues,
        warnings: [],
        errors: [],
      };
      const summary = await commitTourChunk({
        store,
        catalog: tourCatalog,
        actor,
        batchId: groupBatchId(batchId, group.key),
        filename: input.filename,
        now,
        target: { slug, name: group.seriesName },
        parsed: { columns: parsed.columns, rows: fileGroup?.rows ?? [], errors: [], warnings: [] },
        dry: groupDry,
        lines,
        primaryArtists: [],
        decisions: {
          picks: { ...(input.decisions.picks ?? {}), ...pickFromSameEvent(input.decisions.sameEvent) },
          moves: input.decisions.moves,
          names: input.decisions.names,
        },
        kind: 'festival',
      });
      for (const a of summary.createdArtists) {
        changes.push({ tableName: 'canonical_artists', rowKey: { key: a.key }, action: 'created', oldValue: null, newValue: { name: a.name }, editionChangeId: null });
      }
      for (const w of summary.editionWrites) {
        changes.push({
          tableName: 'event_editions',
          rowKey: { id: w.editionId },
          action: w.created ? 'created' : 'filled',
          oldValue: null,
          newValue: w.created ? null : { addedActs: w.addedActs },
          editionChangeId: w.changeId,
        });
      }
      await record(changes);
      counts.editionsCreated += summary.counts.editionsCreated;
      counts.editionsEnriched += summary.counts.editionsEnriched;
      counts.artistsCreated += summary.createdArtists.length;
      committedLines.push(...summary.committedLines);
      pendingLines.push(...summary.pendingLines);
      skipped.push(...summary.skipped);
      if (summary.pendingLines.length > 0) out = true;
    } catch (err) {
      if (!isBudgetError(err)) throw err;
      await record(changes);
      out = true;
      pendingLines.push(...lines);
    }
  }

  await runReserved(() =>
    log.addToSummary(batchId as string, {
      organizationsCreated: counts.organizationsCreated,
      brandsCreated: counts.brandsCreated,
      seriesCreated: counts.seriesCreated,
      editionsCreated: counts.editionsCreated,
      editionsEnriched: counts.editionsEnriched,
      rowsSaved: committedLines.length,
    }),
  );

  return { batchId, committedLines, pendingLines, skipped, kept, counts };

  // The group's series: the matched one, or a new festival series (never over a series of the same slug).
  async function ensureSeries(group: FestivalGroupResult, region: string, country: string, changes: NewImportChange[]): Promise<string | null> {
    if (group.targetSeriesSlug) return group.targetSeriesSlug;
    const base = group.newSeriesSlug ?? seriesSlugFor(group.seriesName);
    const candidates = [base, group.city ? `${base}-${seriesSlugFor(group.city)}` : null].filter((s): s is string => !!s);
    let slug: string | null = null;
    for (const s of candidates) {
      if (!(await store.getSeries(s))) {
        slug = s;
        break;
      }
    }
    if (!slug) return null;
    const brand = await brandId(group.brandMatch && group.brandMatch.kind !== 'ambiguous' ? group.brandMatch : null, changes);
    // A new brand brings its organizer; an existing brand's blank organizer is a fill (applyFills).
    await store.upsertSeries({
      slug,
      name: group.seriesName,
      kind: 'festival',
      ...(group.city ? { city: group.city } : {}),
      ...(region ? { region } : {}),
      ...(country ? { country } : {}),
    });
    if (brand) await brands.moveSeries([slug], brand);
    counts.seriesCreated++;
    changes.push({
      tableName: 'event_series',
      rowKey: { slug },
      action: 'created',
      oldValue: null,
      newValue: { name: group.seriesName, brandId: brand },
      editionChangeId: null,
    });
    // Later steps of this group use the new slug.
    group.targetSeriesSlug = slug;
    return slug;
  }

  // Blank fields of matched records only. Each is read again first, so a value set since the preview is kept.
  async function applyFills(group: FestivalGroupResult, changes: NewImportChange[]) {
    for (const fill of group.fills) {
      if (fill.kind === 'series_brand') {
        const links = await brands.listSeriesLinks();
        const link = links.find((l) => l.slug === fill.slug);
        if (link?.brandId) continue;
        const id = await brandId(fill.brand, changes);
        if (!id) continue;
        await brands.moveSeries([fill.slug], id);
        counts.fills++;
        changes.push({ tableName: 'event_series', rowKey: { slug: fill.slug }, action: 'filled', oldValue: { brandId: null }, newValue: { brandId: id }, editionChangeId: null });
      } else if (fill.kind === 'series_field') {
        const s = await store.getSeries(fill.slug);
        if (!s || !blank(s[fill.field])) continue;
        await store.upsertSeries({ ...s, [fill.field]: fill.value });
        counts.fills++;
        changes.push({ tableName: 'event_series', rowKey: { slug: fill.slug }, action: 'filled', oldValue: { [fill.field]: null }, newValue: { [fill.field]: fill.value }, editionChangeId: null });
      } else if (fill.kind === 'series_aliases') {
        const s = await store.getSeries(fill.slug);
        if (!s) continue;
        const have = s.aliases ?? [];
        const add = fill.aliases.filter((a) => !have.some((h) => normalizeName(h) === normalizeName(a)));
        if (add.length === 0) continue;
        await store.upsertSeries({ ...s, aliases: [...have, ...add] });
        counts.fills++;
        changes.push({ tableName: 'event_series', rowKey: { slug: fill.slug }, action: 'filled', oldValue: { aliases: have }, newValue: { aliases: [...have, ...add] }, editionChangeId: null });
      } else {
        const b = await brands.getBrand(fill.brandId);
        if (!b || b.organizationIds.length > 0) continue;
        const ids = await orgIds(fill.organizers, changes);
        if (ids.length === 0) continue;
        await brands.saveBrand({ ...b, organizationIds: ids });
        counts.fills++;
        changes.push({ tableName: 'brands', rowKey: { id: b.id }, action: 'filled', oldValue: { organizationIds: [] }, newValue: { organizationIds: ids }, editionChangeId: null });
      }
    }
  }

  // Ticked conflicts take the file value, only while the archive still holds the value the preview showed.
  async function applyTicks(group: FestivalGroupResult, chunk: Set<number>, changes: NewImportChange[]) {
    for (const c of group.conflicts) {
      const key = conflictKey(c);
      if (!ticks.has(key)) continue;
      if ('field' in c) {
        if (!chunk.has(c.line)) continue;
        const row = rowByLine.get(c.line);
        const current = await store.getEdition(c.editionId);
        if (!current || !row) continue;
        const next = tickedEdition(current, c, row);
        if (!next) {
          kept.push(`${current.name}: ${c.field} changed since the preview, kept`);
          continue;
        }
        const w = await writeEdition(store, { edition: { ...next, updatedAt: now }, actor, reason, before: current });
        if (!w.changed) continue;
        counts.ticks++;
        changes.push({
          tableName: 'event_editions',
          rowKey: { id: c.editionId },
          action: 'ticked',
          oldValue: { [c.field]: c.archiveValue },
          newValue: { [c.field]: c.fileValue },
          editionChangeId: w.change?.id ?? null,
        });
      } else if (c.kind === 'series_brand') {
        const link = (await brands.listSeriesLinks()).find((l) => l.slug === c.slug);
        if (!link || link.brandId !== c.archiveBrandId) {
          kept.push(`${group.seriesName}: brand changed since the preview, kept`);
          continue;
        }
        const id = await brandId(c.fileBrand, changes);
        if (!id || id === c.archiveBrandId) continue;
        await brands.moveSeries([c.slug], id);
        counts.ticks++;
        changes.push({ tableName: 'event_series', rowKey: { slug: c.slug }, action: 'ticked', oldValue: { brandId: c.archiveBrandId }, newValue: { brandId: id }, editionChangeId: null });
      } else {
        const b = await brands.getBrand(c.brandId);
        if (!b || !sameIds(b.organizationIds, c.archiveOrganizationIds)) {
          kept.push(`${b?.name ?? 'Brand'}: organizers changed since the preview, kept`);
          continue;
        }
        const ids = await orgIds(c.fileOrganizers, changes);
        if (ids.length === 0 || sameIds(ids, c.archiveOrganizationIds)) continue;
        await brands.saveBrand({ ...b, organizationIds: ids });
        counts.ticks++;
        changes.push({ tableName: 'brands', rowKey: { id: b.id }, action: 'ticked', oldValue: { organizationIds: c.archiveOrganizationIds }, newValue: { organizationIds: ids }, editionChangeId: null });
      }
    }
  }
}

// "Same event?" answers become picks for the tour commit: an edition id picks it; "new" stays a new edition.
function pickFromSameEvent(answers: Record<number, string> | undefined): Record<number, string> {
  const out: Record<number, string> = {};
  for (const [line, pick] of Object.entries(answers ?? {})) out[Number(line)] = pick;
  return out;
}

// The edition with the file value in place of the archive value, or null when the archive changed since.
// A "Weekend N" row changes that weekend's dates; other rows change the edition's own.
export function tickedEdition(current: Edition, c: EditionConflict, row: TourRow): Edition | null {
  if (c.field === 'venue') {
    if (normalizeName(current.venue ?? '') !== normalizeName(c.archiveValue)) return null;
    const { venueId: _venueId, ...rest } = current;
    return { ...rest, venue: c.fileValue } as Edition;
  }
  if (row.weekend !== undefined) {
    const weekends = current.weekends ?? [];
    const w = weekends.find((x) => x.weekend === row.weekend);
    if (!w) return null;
    const have = c.field === 'startDate' ? w.startDate : w.endDate;
    if (have !== c.archiveValue) return null;
    const next = weekends.map((x) => (x.weekend === row.weekend ? { ...x, [c.field]: c.fileValue } : x));
    return { ...current, weekends: next };
  }
  const have = c.field === 'startDate' ? current.startDate : current.endDate;
  if (have !== c.archiveValue) return null;
  if (c.field === 'startDate') return { ...current, startDate: c.fileValue, year: Number(c.fileValue.slice(0, 4)) };
  return { ...current, endDate: c.fileValue };
}
