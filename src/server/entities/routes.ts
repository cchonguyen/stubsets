import { RequestHandler, Response, Router } from 'express';
import { getSupabaseClient } from '../supabase';
import { createSupabaseBrandStore } from '../brands/store';
import { runSeriesCleanup } from './seriesCleanup';
import { SERIES_CLEANUP_PLAN } from './seriesCleanupPlan';
import { fixSeriesIssue, seriesHealth } from './seriesHealth';
import { applyArtistBrandCleanup, previewArtistBrandCleanup } from './artistBrandCleanup';
import { applyHeadlinerFill, previewHeadlinerFill, type HeadlinerFillApplyItem } from './headlinerFill';
import { InputError, PipelineDeps } from '../lineup/pipeline';
import { logServerError, redactSecrets } from '../lineup/http';
import { defaultFinders, DetailFinder, researchEditionFacts } from '../events/details';
import { isLinking } from './linkingStore';
import { nameIndex, possibleDuplicates } from './link';
import { EntityIntegrityError } from './integrity';
import {
  addArtistAka,
  appearancesFromRefs,
  ArtistChangeInput,
  CANONICAL_EDITION_LIMIT,
  EditionStatusFilter,
  isOwner,
  mergeArtists,
  planArtistChange,
  removeArtistAka,
  renameArtist,
  summarizeEdition,
  saveSeriesLogged,
  withBuiltSeriesName,
  undoHistory,
  unifyArtists,
  withAkas,
} from './canonicalManage';
import { MAX_CLEANUP_ROWS, type ArtistCleanupReport, type ArtistCleanupRow } from './artistCleanupCsv';
import { artistIdsByKey, mergeCleanupRow, notSamePairsFor, runGuardedArtistCleanup, sameArtistRows, splitCleanupRow, xHalves, type SameArtistKind } from './sameArtist';
import { CanonicalHistoryCursorError, CanonicalHistoryEntry, CanonicalStoreError, computePortraitHealthCounts, EditionOccurrenceConflictError, isVerifiedStatus } from '../lineup/store/types';
import { currentMember } from '../auth/requestScope';
import { brandsRouter } from '../brands/routes';
import {
  CanonicalInputError,
  EditionNotFoundError,
  confirmCanonicalEdition,
  editEditionFacts,
  mergeCanonicalEditions,
  parseCanonicalInput,
  parseEditionFacts,
} from '../lineup/canonicalIngest';
import { seriesSlugFor } from '../lineup/text';
import type { ArtistPortrait, Edition, SeriesKind, SeriesRecord, SourceType } from '../lineup/types';
import { addEditionAct, ownerVerifyEdition, writeEdition } from '../canon/editions';
import { venueLocation } from '../canon/venueLocation';
import { suggestVenueNames } from '../canon/venueSuggest';
import { applyVenueFill, inferVenuePlaces, planVenueFill } from '../canon/venueFill';
import { applyVenueMerge, planVenueMerges, syncCanonicalVenueMerge, VenueMergeError } from '../canon/venueMerge';
import { confirmInference, rejectReviewedInference } from '../canon/inferenceReview';
import { lineupProposalPayload, matchEditionName, offersForEditions, prepareCatalog } from '../canon/nameArtists';
import { normalizeName } from '../lineup/normalizeName';
import {
  addAlias,
  addLink,
  createEntity,
  linkVenuePlaces,
  ManageError,
  mergeEntity,
  removeAlias,
  removeLink,
  renameEntity,
  updateAttrs,
  updatePerson,
  venuePlaceConflicts,
} from './manage';

// listSeries caps at 5000 (supabaseStore and fileStore).
const SERIES_LIST_MAX = 5000;

// Canonical artist preview and apply. The body is one operation. Unknown ops, missing
// name/into and extra fields are refused with 400. The apply body also takes previewFingerprint.
const ARTIST_OPS = ['rename', 'alias-add', 'alias-remove', 'merge'] as const;
const PREVIEW_STALE = 'Preview is out of date; review it again';

// Owner's Changes list (slice UX3): canonical operations only, newest first, 50 per page. The manifest and
// member details stay on the server; a row carries only what the list shows.
const CHANGES_PAGE = 50;

type ChangeManifest = { summary?: unknown; canonical?: { artists?: Record<string, unknown>; aliases?: Record<string, unknown> } };

const namesIn = (list: unknown): string[] =>
  Array.isArray(list) ? list.flatMap((x) => (x && typeof x === 'object' && typeof (x as { name?: unknown }).name === 'string' ? [(x as { name: string }).name] : [])) : [];
const akasIn = (list: unknown): string[] =>
  Array.isArray(list) ? list.flatMap((x) => (x && typeof x === 'object' && typeof (x as { alias?: unknown }).alias === 'string' ? [(x as { alias: string }).alias] : [])) : [];

// One side of a change as text: the artist names, then the AKAs ("Old Artist · AKA Old AKA"). "none" when empty.
function changeSide(canonical: ChangeManifest['canonical'], side: 'before' | 'after'): string {
  const names = namesIn(canonical?.artists?.[side]);
  const akas = akasIn(canonical?.aliases?.[side]);
  return [names.join(', '), akas.length ? `AKA ${akas.join(', ')}` : ''].filter(Boolean).join(' · ') || 'none';
}

function changeRow(entry: CanonicalHistoryEntry) {
  const m = (entry.manifest && typeof entry.manifest === 'object' ? entry.manifest : {}) as ChangeManifest;
  return {
    id: entry.id,
    operation: entry.operation,
    summary: typeof m.summary === 'string' ? m.summary : '',
    time: entry.createdAt,
    before: changeSide(m.canonical, 'before'),
    after: changeSide(m.canonical, 'after'),
    undoneAt: entry.undoneAt ?? null,
  };
}

function artistChangeBody(body: unknown, withFingerprint: boolean): { input: ArtistChangeInput; previewFingerprint?: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ManageError('Send one operation: rename, alias-add, alias-remove or merge.', 400);
  const fields = body as Record<string, unknown>;
  const op = fields.op;
  if (typeof op !== 'string' || !(ARTIST_OPS as readonly string[]).includes(op)) throw new ManageError('Unknown operation.', 400);
  const field = op === 'merge' ? 'into' : 'name';
  const allowed = ['op', field, ...(withFingerprint ? ['previewFingerprint'] : [])];
  const extra = Object.keys(fields).find((k) => !allowed.includes(k));
  if (extra !== undefined) throw new ManageError(`Unexpected field: ${extra}.`, 400);
  const value = fields[field];
  if (typeof value !== 'string' || value.trim() === '') throw new ManageError(`Missing ${field}.`, 400);
  const previewFingerprint = fields.previewFingerprint;
  if (withFingerprint && (typeof previewFingerprint !== 'string' || previewFingerprint === '')) {
    throw new ManageError('Missing previewFingerprint.', 400);
  }
  const input: ArtistChangeInput = op === 'merge' ? { op, into: value } : { op: op as 'rename' | 'alias-add' | 'alias-remove', name: value };
  return withFingerprint ? { input, previewFingerprint: previewFingerprint as string } : { input };
}

const SERIES_SOURCES = new Set<SourceType>([
  'clashfinder',
  'promoter',
  'wayback',
  'ticketmaster',
  'setlistfm',
  'musicbrainz',
  'discovered',
  'email',
  'user',
]);

function parseSeriesString(v: unknown, field: string, max = 200): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') throw new ManageError(`${field} must be text.`, 400);
  const t = v.trim();
  if (t.length > max) throw new ManageError(`${field} is too long.`, 400);
  return t || undefined;
}

function parseSeriesKind(v: unknown): SeriesKind {
  if (v === 'festival' || v === 'tour') return v;
  throw new ManageError('kind must be festival or tour.', 400);
}

function parseSeriesAliases(v: unknown): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) {
    throw new ManageError('aliases must be a list of text.', 400);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of v) {
    const t = raw.trim();
    if (!t) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

function parseSeriesSourcePriority(v: unknown): SourceType[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !SERIES_SOURCES.has(x as SourceType))) {
    throw new ManageError('sourcePriority must be a list of valid source types.', 400);
  }
  return [...new Set(v as SourceType[])];
}

// /api/entities: the records behind your events' names (0014).
export function entitiesRouter(deps: PipelineDeps, finders: DetailFinder[] = defaultFinders()): Router {
  const router = Router();

  // Artist and person names and aliases to their record, so the list import
  // can tell that "Joel Zimmerman" is already on an event as "deadmau5".
  // Empty without the entity tables.
  router.get('/entities/names', async (_req, res) => {
    try {
      if (!isLinking(deps.store)) return res.json({ names: {} });
      const [entities, aliases] = await Promise.all([deps.store.listEntities(), deps.store.listEntityAliases()]);
      res.json({ names: nameIndex(entities, aliases, ['artist', 'person']) });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Everything below needs the entity tables (migration 0014).
  const manage =
    (fn: (req: any) => Promise<unknown>) =>
    async (req: any, res: Response) => {
      try {
        if (!isLinking(deps.store)) {
          return res.status(503).json({ error: 'Manage needs migration 0014 (the entity tables) in Supabase.' });
        }
        res.json(await fn(req));
      } catch (err) {
        if (err instanceof ManageError) return res.status(err.status).json({ error: err.message, conflict: err.conflict });
        if (err instanceof EntityIntegrityError) return res.status(409).json({ error: err.message });
        logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    };
  const store = deps.store;

  // Owner-only canonical archive (spec Phase 1). Members get 403.
  const ownerOnly: RequestHandler = (_req, res, next) => {
    if (isOwner(currentMember())) {
      next();
      return;
    }
    res.status(403).json({ error: 'Only the owner can do this.' });
  };
  // Helper to return HTTP 409 with conflict details on edition occurrence collisions.
  function sendOccurrenceConflict(res: Response, err: unknown): boolean {
    if (err instanceof EditionOccurrenceConflictError || (err instanceof Error && err.name === 'EditionOccurrenceConflictError')) {
      const conflictingEdition = (err as EditionOccurrenceConflictError).conflictingEdition;
      res.status(409).json({ error: err.message, ...(conflictingEdition ? { conflictingEdition } : {}) });
      return true;
    }
    return false;
  }

  // Canonical confirm (Phase 2a). Preview by default; { apply: true } writes.
  router.post('/manage/canonical/confirm', ownerOnly, async (req, res) => {
    try {
      const input = parseCanonicalInput(req.body);
      res.json(await confirmCanonicalEdition(store, input));
    } catch (err) {
      if (err instanceof CanonicalInputError) return res.status(400).json({ error: err.message });
      if (sendOccurrenceConflict(res, err)) return;
      if (err instanceof EntityIntegrityError) return res.status(409).json({ error: err.message });
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Edition facts (GA4): name, dates, venue, city with a required source note. Owner only; catalog only.
  router.patch('/manage/canonical/editions/:id/facts', ownerOnly, async (req, res) => {
    try {
      const input = parseEditionFacts(req.body);
      res.json({ edition: await editEditionFacts(store, String(req.params.id), input) });
    } catch (err) {
      if (err instanceof CanonicalInputError) return res.status(400).json({ error: err.message });
      if (err instanceof EditionNotFoundError) return res.status(404).json({ error: err.message });
      if (sendOccurrenceConflict(res, err)) return;
      if (err instanceof EntityIntegrityError) return res.status(409).json({ error: err.message });
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Check details for canonical edition facts (draft or stored). Owner only.
  router.post('/manage/canonical/editions/:id/details', ownerOnly, async (req, res) => {
    try {
      const edition = await store.getEdition(String(req.params.id));
      if (!edition) return res.status(404).json({ error: 'Edition not found.' });
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const name = typeof body.name === 'string' && body.name.trim() !== '' ? body.name.trim() : edition.name;
      const startDate = body.startDate !== undefined ? (typeof body.startDate === 'string' && body.startDate.trim() !== '' ? body.startDate.trim() : null) : (edition.startDate ?? null);
      const endDate = body.endDate !== undefined ? (typeof body.endDate === 'string' && body.endDate.trim() !== '' ? body.endDate.trim() : null) : (edition.endDate ?? null);
      const venue = body.venue !== undefined ? (typeof body.venue === 'string' && body.venue.trim() !== '' ? body.venue.trim() : null) : (edition.venue ?? null);
      const city = body.city !== undefined ? (typeof body.city === 'string' && body.city.trim() !== '' ? body.city.trim() : null) : (edition.city ?? null);
      const country = edition.country ?? null;
      const parsedYear = startDate ? Number(startDate.slice(0, 4)) : null;
      const draftYear = parsedYear && Number.isInteger(parsedYear) ? parsedYear : null;
      const year = draftYear ?? edition.year ?? null;
      const useGemini = body.useGemini === true;

      const details = await researchEditionFacts(
        { id: edition.id, name, startDate, endDate, venue, city, country, year },
        finders,
        {
          fetcher: deps.fetcher,
          now: deps.now ? deps.now() : new Date(),
          reader: deps.reader,
          useGemini,
        },
      );
      res.json(details);
    } catch (err) {
      if (err instanceof InputError) return res.status(400).json({ error: err.message });
      if (err instanceof EntityIntegrityError) return res.status(409).json({ error: err.message });
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Owner verifies a provisional shared edition. Goes through writeEdition, so undo works.
  // Normalized names of series (name, brand, aliases), venues and organizations: a name remainder equal to one of
  // these blocks a lineup match (docs/archive/edition-lineup-from-name-spec.md, Matching rule 4).
  const NAME_MATCH_EDITION_LIMIT = 5000;
  async function namedPlaceRemainders(s: typeof store): Promise<Set<string>> {
    const out = new Set<string>();
    for (const series of await s.listSeries()) {
      for (const n of [series.name, series.brand, ...(series.aliases ?? [])]) {
        if (n) out.add(normalizeName(n));
      }
    }
    for (const entity of await s.listEntities()) {
      if ((entity.kind === 'venue' || entity.kind === 'series') && !entity.mergedIntoId && entity.nameNormalized) {
        out.add(entity.nameNormalized);
      }
    }
    out.delete('');
    return out;
  }

  // Find gaps: every edition whose name starts with a catalog artist who is not on its lineup yet, less the ones the
  // owner dismissed (editionId and artist key, in the owner's settings).
  const NAME_GAPS_DISMISSED = 'nameGapsDismissed';
  const NAME_GAPS_DISMISSED_MAX = 2000;
  // Persisted in Postgres jsonb via putSetting, which rejects \u0000 NUL bytes.
  const dismissKey = (editionId: string, artistKey: string) => JSON.stringify([editionId, artistKey]);
  router.get(
    '/manage/canonical/name-matches',
    ownerOnly,
    manage(async () => {
      // Headers only (one query), then the lineups of the few editions whose name matched. Loading every
      // edition in full cost a round trip per 100 editions and hit the Worker's subrequest budget.
      const [headers, artists, blocked, dismissedList] = await Promise.all([
        store.listEditionHeaders({ limit: NAME_MATCH_EDITION_LIMIT }),
        store.listArtists(),
        namedPlaceRemainders(store),
        store.getSetting<string[]>(NAME_GAPS_DISMISSED),
      ]);
      const dismissed = new Set(dismissedList ?? []);
      const catalog = prepareCatalog(artists.map((a) => ({ key: a.key, name: a.name })));
      const named = [];
      for (const edition of headers) {
        const match = matchEditionName(edition.name, catalog, blocked);
        if (match) named.push({ edition, match });
      }
      if (!named.length) return { matches: [] };
      const refs = await store.listEditionArtistRefs({ editionIds: named.map((n) => n.edition.id) });
      const onLineup = new Set(refs.map((r) => `${r.editionId}\u0000${r.artistKey}`));
      const matches = [];
      for (const { edition, match } of named) {
        if (onLineup.has(`${edition.id}\u0000${match.artistKey}`) || dismissed.has(dismissKey(edition.id, match.artistKey))) continue;
        matches.push({ editionId: edition.id, editionName: edition.name, artistKey: match.artistKey, artistName: match.artistName });
      }
      return { matches };
    }),
  );

  // The owner dismisses a gap: that act is not offered for that edition again. Kept in the owner's own settings; no
  // shared record changes, so there is nothing to undo on the edition.
  router.post('/manage/canonical/name-matches/dismiss', ownerOnly, async (req, res) => {
    try {
      const editionId = String(req.body?.editionId ?? '');
      const artistKey = String(req.body?.artistKey ?? '');
      if (!editionId || !artistKey) return res.status(400).json({ error: 'Which gap?' });
      const current = ((await store.getSetting<string[]>(NAME_GAPS_DISMISSED)) ?? []).filter((k) => !k.includes('\u0000'));
      const key = dismissKey(editionId, artistKey);
      if (!current.includes(key)) await store.putSetting(NAME_GAPS_DISMISSED, [...current, key].slice(-NAME_GAPS_DISMISSED_MAX));
      res.json({ ok: true });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Member proposal: a signed-in member proposes a catalog artist named in a shared edition's name. The owner
  // approves or rejects it in the Changes queue. Stored as a review item with no user id and no personal field.
  router.post('/canon/lineup-proposals', (_req: any, res: Response, next: () => void) =>
    currentMember() ? next() : res.status(401).json({ error: 'Sign in to propose an act.' }), async (req, res) => {
    try {
      const edition = await store.getEdition(String(req.body?.editionId ?? ''));
      if (!edition) return res.status(404).json({ error: 'Edition not found.' });
      const artist = await store.getArtist(String(req.body?.artistKey ?? ''));
      if (!artist) return res.status(404).json({ error: 'Artist is not in the catalog.' });
      if (edition.performances.some((p) => p.artistKey === artist.key)) return res.status(409).json({ error: 'Already on the lineup.' });
      const blocked = await namedPlaceRemainders(store);
      if (!matchEditionName(edition.name, [{ key: artist.key, name: artist.name }], blocked)) {
        return res.status(409).json({ error: 'The edition name does not start with this artist.' });
      }
      const open = (await store.listReviewItems({ status: 'open', kind: 'lineup_proposal' })).find(
        (r) => r.editionId === edition.id && (r.payload as { artistKey?: string }).artistKey === artist.key,
      );
      if (open) return res.json({ ok: true, duplicate: true, id: open.id });
      const item = await store.addReviewItem({
        kind: 'lineup_proposal',
        editionId: edition.id,
        payload: lineupProposalPayload(edition.name, { key: artist.key, name: artist.name }) as unknown as Record<string, unknown>,
      });
      res.json({ ok: true, duplicate: false, id: item.id });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // A venue's known location from the shared venue records (docs/specs/venue-location-fill.md): one location, the
  // choices when the records name more than one place, or none. Location fields only, never a personal field.
  router.get('/canon/venue-location', (_req: any, res: Response, next: () => void) =>
    currentMember() ? next() : res.status(401).json({ error: 'Sign in to look up a venue.' }), async (req, res) => {
    try {
      const name = String(req.query?.name ?? '').slice(0, 200);
      res.json(await venueLocation(store, name));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Shared venue names for the venue box while typing (venueSuggest.ts): names only, never who logged them.
  router.get('/canon/venues/suggest', (_req: any, res: Response, next: () => void) =>
    currentMember() ? next() : res.status(401).json({ error: 'Sign in to see venue names.' }), async (req, res) => {
    try {
      const q = String(req.query?.q ?? '').slice(0, 200);
      const venues =
        typeof store.listCanonicalVenueNames === 'function'
          ? (await store.listCanonicalVenueNames()).map((name) => ({ name }))
          : await store.listCanonicalVenues();
      res.set('Cache-Control', 'private, max-age=300');
      res.json({ names: suggestVenueNames(venues, q) });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Slim canonical artist key+name list for Brands/Series autocomplete (cached client-side for 30 min).
  router.get('/canon/artists/suggest', (_req: any, res: Response, next: () => void) =>
    currentMember() ? next() : res.status(401).json({ error: 'Sign in to see artist names.' }), async (_req, res) => {
    try {
      const artists =
        typeof store.listCanonicalArtistNames === 'function'
          ? await store.listCanonicalArtistNames()
          : (await store.listArtists()).map((a) => ({ key: a.key, name: a.name }));
      res.set('Cache-Control', 'private, max-age=300');
      res.json({ artists });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Member lineup offers: the catalog acts named in the given linked editions' names that their lineups lack.
  // Returns catalog names and edition ids only, never a personal field. The member tap uses POST /canon/lineup-proposals.
  router.get('/canon/lineup-offers', (_req: any, res: Response, next: () => void) =>
    currentMember() ? next() : res.status(401).json({ error: 'Sign in to see offers.' }), async (req, res) => {
    try {
      const ids = [...new Set(String(req.query?.editionIds ?? '').split(',').map((id) => id.trim()).filter(Boolean))].slice(0, 500);
      if (!ids.length) return res.json({ offers: [] });
      const [headers, refs, catalog, blocked] = await Promise.all([
        store.getEditionHeaders(ids),
        store.listEditionArtistRefs({ editionIds: ids }),
        typeof store.listArtistNames === 'function'
          ? store.listArtistNames()
          : store.listArtists().then((list) => list.map((a) => ({ key: a.key, name: a.name }))),
        namedPlaceRemainders(store),
      ]);
      const refsByEdition = new Map<string, Array<{ artistKey: string }>>();
      for (const r of refs) {
        const list = refsByEdition.get(r.editionId);
        if (list) list.push({ artistKey: r.artistKey });
        else refsByEdition.set(r.editionId, [{ artistKey: r.artistKey }]);
      }
      const editions = headers.map((h) => ({ id: h.id, name: h.name, performances: refsByEdition.get(h.id) ?? [] }));
      res.json({ offers: offersForEditions(editions, catalog, blocked) });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Owner approves a member's lineup proposal. The match is re-checked, the act goes through addEditionAct.
  router.post('/manage/canonical/proposals/:id/approve', ownerOnly, async (req, res) => {
    try {
      const rawItem = store.getReviewItem
        ? await store.getReviewItem(String(req.params.id))
        : (await store.listReviewItems({ kind: 'lineup_proposal' })).find((r) => r.id === String(req.params.id));
      const item = rawItem && rawItem.kind === 'lineup_proposal' ? rawItem : undefined;
      if (!item) return res.status(404).json({ error: 'No such proposal.' });
      if (item.status !== 'open') return res.status(409).json({ error: 'That proposal is already closed.' });
      const edition = item.editionId ? await store.getEdition(item.editionId) : null;
      if (!edition) return res.status(404).json({ error: 'That proposal\'s edition no longer exists.' });
      const p = item.payload as { artistKey?: string; artistName?: string };
      const artist = p.artistKey ? await store.getArtist(p.artistKey) : null;
      if (!artist) return res.status(409).json({ error: 'Artist is no longer in the catalog.' });
      const blocked = await namedPlaceRemainders(store);
      if (!matchEditionName(edition.name, [{ key: artist.key, name: artist.name }], blocked)) {
        return res.status(409).json({ error: 'The edition name no longer matches this artist.' });
      }
      const result = await addEditionAct(store, {
        editionId: edition.id,
        artistKey: artist.key,
        artistName: artist.name,
        actor: 'member proposal',
        reason: 'member proposal',
      });
      if (!result.ok && result.reason === 'already_listed') {
        await store.resolveReviewItem(item.id, 'owner', 'dismissed');
        return res.status(409).json({ error: 'Already on the lineup.' });
      }
      if (!result.ok) return res.status(404).json({ error: 'Edition not found.' });
      await store.resolveReviewItem(item.id, 'owner', 'promoted');
      res.json({ ok: true, changeId: result.changeId });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Owner taps an artist named in the edition's name onto its lineup. The server re-checks the match.
  router.post('/manage/canonical/editions/:id/lineup', ownerOnly, async (req, res) => {
    try {
      const edition = await store.getEdition(String(req.params.id));
      if (!edition) return res.status(404).json({ error: 'Edition not found.' });
      const artist = await store.getArtist(String(req.body?.artistKey ?? ''));
      if (!artist) return res.status(404).json({ error: 'Artist is not in the catalog.' });
      const blocked = await namedPlaceRemainders(store);
      const match = matchEditionName(edition.name, [{ key: artist.key, name: artist.name }], blocked);
      if (!match) return res.status(409).json({ error: 'The edition name does not start with this artist.' });
      const result = await addEditionAct(store, {
        editionId: edition.id,
        artistKey: artist.key,
        artistName: artist.name,
        actor: 'owner',
        reason: 'edition name',
      });
      if (!result.ok) {
        return res.status(result.reason === 'unknown' ? 404 : 409).json({ error: result.reason === 'already_listed' ? 'Already on the lineup.' : 'Edition not found.' });
      }
      res.json({ ok: true, changeId: result.changeId });
    } catch (err) {
      if (sendOccurrenceConflict(res, err)) return;
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/editions/:id/verify', ownerOnly, async (req, res) => {
    try {
      const result = await ownerVerifyEdition(store, {
        editionId: String(req.params.id),
        actor: 'owner',
        reason: 'verified by owner',
      });
      if (!result.ok) {
        if (result.reason === 'unknown') return res.status(404).json({ error: 'Edition not found.' });
        return res.status(409).json({ error: 'Only a provisional edition can be verified here.' });
      }
      res.json({
        ok: true,
        changeId: result.changeId,
        verifiedActs: result.verifiedActs,
        edition: { id: result.edition.id, name: result.edition.name, status: result.edition.status },
      });
    } catch (err) {
      if (sendOccurrenceConflict(res, err)) return;
      if (err instanceof EntityIntegrityError) return res.status(409).json({ error: err.message });
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Marks an edition as announced but not held, or clears the mark (0084). Logged and undoable.
  router.post('/manage/canonical/editions/:id/cancelled', ownerOnly, async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : null;
      if (!body || typeof body.cancelled !== 'boolean') return res.status(400).json({ error: 'Send { cancelled: true } or { cancelled: false }.' });
      const { setEditionCancelled } = await import('../canon/editionCancel');
      const result = await setEditionCancelled(store, { editionId: String(req.params.id), cancelled: body.cancelled, actor: 'owner' });
      if (!result.ok) return res.status(404).json({ error: 'Edition not found.' });
      res.json({ ok: true, changed: result.changed, changeId: result.changeId, cancelled: !!result.edition.cancelled });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/editions/:id/merge', ownerOnly, async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : null;
      if (!body) return res.status(400).json({ error: 'Send a JSON body.' });
      const dropIds = Array.isArray(body.dropIds)
        ? body.dropIds
        : typeof body.dropId === 'string'
          ? [body.dropId]
          : [];
      const result = await mergeCanonicalEditions(store, {
        keepId: String(req.params.id),
        dropIds,
        factChoices: body.factChoices && typeof body.factChoices === 'object' && !Array.isArray(body.factChoices)
          ? (body.factChoices as Record<string, unknown>)
          : undefined,
        combineAsWeekends: body.combineAsWeekends === true,
        reason: typeof body.reason === 'string' ? body.reason : undefined,
        actor: 'owner',
      });
      res.json(result);
    } catch (err) {
      if (err instanceof CanonicalInputError) return res.status(400).json({ error: err.message });
      if (err instanceof EditionNotFoundError) return res.status(404).json({ error: err.message });
      if (sendOccurrenceConflict(res, err)) return;
      if (err instanceof EntityIntegrityError) return res.status(409).json({ error: err.message });
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Canonical series management (owner only).
  router.get('/manage/canonical/series', ownerOnly, async (req, res) => {
    try {
      const query = typeof req.query.query === 'string' ? req.query.query : undefined;
      const brand = typeof req.query.brand === 'string' ? req.query.brand : undefined;
      const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      // No limit asked: the whole list (store maximum 5000). The store's default of 100 cut Manage off at "K".
      const limit = rawLimit !== undefined && Number.isFinite(rawLimit) ? rawLimit : SERIES_LIST_MAX;
      const series = await store.listSeries({ query, brand, limit });
      res.json({ series, total: series.length });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/series', ownerOnly, async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : null;
      if (!body) throw new ManageError('Send a JSON body.', 400);
      const name = parseSeriesString(body.name, 'name');
      if (!name) throw new ManageError('Series name is required.', 400);
      const rawSlug = parseSeriesString(body.slug, 'slug', 120);
      const slug = seriesSlugFor(rawSlug ?? name);
      if (!slug) throw new ManageError('Series slug must contain letters or digits.', 400);
      if (await store.getSeries(slug)) throw new ManageError(`Series "${slug}" already exists.`, 409);

      const kind: SeriesKind = 'kind' in body ? parseSeriesKind(body.kind) : 'festival';
      const brand = parseSeriesString(body.brand, 'brand');
      const qualifier = parseSeriesString(body.qualifier, 'qualifier', 120);
      const city = parseSeriesString(body.city, 'city', 200);
      const region = parseSeriesString(body.region, 'region', 100);
      const country = parseSeriesString(body.country, 'country', 100);
      if (kind === 'tour' && (city || region || country)) {
        throw new ManageError('Tour series cannot have a fixed city, region, or country.', 400);
      }
      const aliases = body.aliases !== undefined ? parseSeriesAliases(body.aliases) : undefined;
      const artistKeys =
        Array.isArray(body.artistKeys)
          ? [...new Set(body.artistKeys.filter((k): k is string => typeof k === 'string').map((k) => normalizeName(k)).filter(Boolean))]
          : undefined;
      const lineupUrl = parseSeriesString(body.lineupUrl, 'lineupUrl', 2000);
      const sourcePriority = body.sourcePriority !== undefined ? parseSeriesSourcePriority(body.sourcePriority) : undefined;

      const record: SeriesRecord = {
        slug,
        name,
        kind,
        ...(brand ? { brand } : {}),
        ...(artistKeys?.length ? { artistKeys } : {}),
        ...(qualifier ? { qualifier } : {}),
        ...(city ? { city } : {}),
        ...(region ? { region } : {}),
        ...(country ? { country } : {}),
        ...(aliases?.length ? { aliases } : {}),
        ...(lineupUrl ? { lineupUrl } : {}),
        ...(sourcePriority?.length ? { sourcePriority } : {}),
      };
      await store.upsertSeries(withBuiltSeriesName(record));
      res.status(201).json({ series: (await store.getSeries(slug)) ?? withBuiltSeriesName(record) });
    } catch (err) {
      if (err instanceof ManageError) return res.status(err.status).json({ error: err.message, conflict: err.conflict });
      if (err instanceof EntityIntegrityError) return res.status(409).json({ error: err.message });
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.patch('/manage/canonical/series/:slug', ownerOnly, async (req, res) => {
    try {
      const slug = String(req.params.slug);
      const existing = await store.getSeries(slug);
      if (!existing) throw new ManageError('No such series.', 404);
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : null;
      if (!body) throw new ManageError('Send a JSON body.', 400);

      const next: SeriesRecord = { ...existing };
      if ('name' in body) {
        const name = parseSeriesString(body.name, 'name');
        if (!name) throw new ManageError('Series name cannot be blank.', 400);
        next.name = name;
      }
      if ('kind' in body) {
        next.kind = parseSeriesKind(body.kind);
      }
      const effectiveKind: SeriesKind = next.kind === 'tour' ? 'tour' : 'festival';
      const passedCity = 'city' in body ? parseSeriesString(body.city, 'city', 200) : undefined;
      const passedRegion = 'region' in body ? parseSeriesString(body.region, 'region', 100) : undefined;
      const passedCountry = 'country' in body ? parseSeriesString(body.country, 'country', 100) : undefined;
      if (effectiveKind === 'tour') {
        if (passedCity || passedRegion || passedCountry) {
          throw new ManageError('Tour series cannot have a fixed city, region, or country.', 400);
        }
        delete next.city;
        delete next.region;
        delete next.country;
      } else {
        if ('city' in body) {
          if (passedCity) next.city = passedCity;
          else delete next.city;
        }
        if ('region' in body) {
          if (passedRegion) next.region = passedRegion;
          else delete next.region;
        }
        if ('country' in body) {
          if (passedCountry) next.country = passedCountry;
          else delete next.country;
        }
      }
      if ('brand' in body) {
        const brand = parseSeriesString(body.brand, 'brand');
        if (brand) next.brand = brand;
        else delete next.brand;
      }
      if ('qualifier' in body) {
        const qualifier = parseSeriesString(body.qualifier, 'qualifier', 120);
        if (qualifier) next.qualifier = qualifier;
        else delete next.qualifier;
      }
      if ('artistKeys' in body) {
        const keys = Array.isArray(body.artistKeys)
          ? [...new Set(body.artistKeys.filter((k): k is string => typeof k === 'string').map((k) => normalizeName(k)).filter(Boolean))]
          : [];
        if (keys.length) next.artistKeys = keys;
        else delete next.artistKeys;
      }
      if ('aliases' in body) {
        const aliases = body.aliases === null ? [] : parseSeriesAliases(body.aliases);
        if (aliases.length) next.aliases = aliases;
        else delete next.aliases;
      }
      if ('lineupUrl' in body) {
        const lineupUrl = parseSeriesString(body.lineupUrl, 'lineupUrl', 2000);
        if (lineupUrl) next.lineupUrl = lineupUrl;
        else delete next.lineupUrl;
      }
      if ('sourcePriority' in body) {
        const sourcePriority = body.sourcePriority === null ? [] : parseSeriesSourcePriority(body.sourcePriority);
        if (sourcePriority.length) next.sourcePriority = sourcePriority;
        else delete next.sourcePriority;
      }

      await saveSeriesLogged(store, existing, next);
      res.json({ series: (await store.getSeries(slug)) ?? next });
    } catch (err) {
      if (err instanceof ManageError) return res.status(err.status).json({ error: err.message, conflict: err.conflict });
      if (err instanceof EntityIntegrityError) return res.status(409).json({ error: err.message });
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/series/:slug/merge', ownerOnly, async (req, res) => {
    try {
      const keepSlug = String(req.params.slug);
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : null;
      const dropSlug = body ? parseSeriesString(body.dropSlug, 'dropSlug', 120) : undefined;
      if (!dropSlug) throw new ManageError('dropSlug is required.', 400);
      if (dropSlug === keepSlug) throw new ManageError('Cannot merge a series into itself.', 400);
      if (!(await store.getSeries(keepSlug))) throw new ManageError(`Series "${keepSlug}" not found.`, 404);
      if (!(await store.getSeries(dropSlug))) throw new ManageError(`Series "${dropSlug}" not found.`, 404);
      const merged = await store.mergeSeries(keepSlug, dropSlug);
      res.json({ series: await store.getSeries(keepSlug), merged });
    } catch (err) {
      if (err instanceof ManageError) return res.status(err.status).json({ error: err.message, conflict: err.conflict });
      if (err instanceof EntityIntegrityError) return res.status(409).json({ error: err.message });
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Reusable single-transaction artist entity cleanup (docs/archive/artist-entity-cleanup.md).
  const ARTIST_CLEANUP_BY = { actor: 'system:artist-cleanup', reason: 'Artist entity cleanup' };
  const readCleanupRows = (body: unknown): ArtistCleanupRow[] => {
    const raw = (body as { rows?: unknown } | null)?.rows;
    if (!Array.isArray(raw) || raw.length === 0) throw new ManageError('rows must be a non-empty array.', 400);
    if (raw.length > MAX_CLEANUP_ROWS) throw new ManageError(`At most ${MAX_CLEANUP_ROWS} rows per upload.`, 400);
    return raw as ArtistCleanupRow[];
  };
  router.post('/manage/canonical/artist-cleanup/preview', ownerOnly, async (req, res) => {
    try {
      const rows = readCleanupRows(req.body);
      res.json(await runGuardedArtistCleanup(store, rows, { dryRun: true, ...ARTIST_CLEANUP_BY }));
    } catch (err) {
      if (err instanceof ManageError) return res.status(err.status).json({ error: err.message });
      if (err instanceof CanonicalStoreError && err.code === 'forbidden') return res.status(403).json({ error: err.message });
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post('/manage/canonical/artist-cleanup/apply', ownerOnly, async (req, res) => {
    try {
      const rows = readCleanupRows(req.body);
      res.json(await runGuardedArtistCleanup(store, rows, { dryRun: false, ...ARTIST_CLEANUP_BY }));
    } catch (err) {
      if (err instanceof ManageError) return res.status(err.status).json({ error: err.message });
      if (err instanceof CanonicalStoreError && err.code === 'forbidden') return res.status(403).json({ error: err.message });
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  // "Same artist?" list (docs/specs/artist-data-hygiene.md): the owner answers each pair Merge, Split or Different.
  // Merge and Split run through the same logged cleanup as the CSV upload; Different is remembered.
  const SAME_ARTIST_BY = { actor: 'owner', reason: 'Same artist? answer' };
  const sameArtistError = (res: Response, err: unknown) => {
    if (err instanceof ManageError) return res.status(err.status).json({ error: err.message });
    if (err instanceof CanonicalStoreError && err.code === 'forbidden') return res.status(403).json({ error: err.message });
    logServerError('entitiesRouter', err);
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  };
  const keyParam = (body: unknown, name: string): string => {
    const v = (body as Record<string, unknown> | null)?.[name];
    if (typeof v !== 'string' || !v.trim()) throw new ManageError(`${name} is required.`, 400);
    return v.trim();
  };
  const runSameArtistRow = async (res: Response, row: ArtistCleanupRow) => {
    const report: ArtistCleanupReport = await runGuardedArtistCleanup(store, [row], { dryRun: false, ...SAME_ARTIST_BY });
    const failed = report.failedResolutions?.[0];
    if (failed) return res.status(409).json({ error: failed.reason, report });
    res.json({ report });
  };
  // Lightweight Manage "Needs you" badge counts (head-only SQL counts; never downloads full artist/portrait/entity tables).
  router.get(
    '/manage/needs-you',
    ownerOnly,
    async (_req, res) => {
      try {
        const [inbox, lookups, sameArtist] = await Promise.all([
          typeof store.countOpenReviewItems === 'function'
            ? store.countOpenReviewItems()
            : store.listReviewItems({ status: 'open' }).then((r) => r.length),
          typeof store.countNeedsReviewCanonicalJobs === 'function'
            ? store.countNeedsReviewCanonicalJobs()
            : (store.listCanonicalJobs ? store.listCanonicalJobs(200) : store.listJobs(200)).then(
                (jobs) => jobs.filter((j) => !j.eventId && j.status === 'needs_review').length,
              ),
          typeof store.countArtistIdCollisions === 'function'
            ? store.countArtistIdCollisions()
            : store.listArtistIdCollisions().then((r) => r.length),
        ]);
        const health = 0;
        res.json({ inbox, lookups, sameArtist, health, total: inbox + lookups + sameArtist + health });
      } catch (err) {
        logServerError('entitiesRouter', err);
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );
  router.get('/manage/canonical/same-artist', ownerOnly, async (_req, res) => {
    try {
      const [artists, notSame, idCollisions, portraits] = await Promise.all([
        store.listArtists(),
        store.listArtistNotSame(),
        store.listArtistIdCollisions(),
        store.listArtistPortraits(),
      ]);
      const ids = artistIdsByKey(artists, portraits);
      res.json({ checks: sameArtistRows(artists.map(({ key, name, mbid }) => ({ key, name, mbid })), { notSame, idCollisions, ids }) });
    } catch (err) {
      sameArtistError(res, err);
    }
  });
  router.post('/manage/canonical/same-artist/merge', ownerOnly, async (req, res) => {
    try {
      const fromKey = keyParam(req.body, 'from');
      const intoKey = keyParam(req.body, 'into');
      if (fromKey === intoKey) throw new ManageError('Pick two different artists to merge.', 400);
      const [from, into] = await Promise.all([store.getArtist(fromKey), store.getArtist(intoKey)]);
      if (!from || !into) throw new ManageError('One of these artists no longer exists. Refresh the list.', 404);
      await runSameArtistRow(res, mergeCleanupRow(from, into));
    } catch (err) {
      sameArtistError(res, err);
    }
  });
  router.post('/manage/canonical/same-artist/split', ownerOnly, async (req, res) => {
    try {
      const combo = await store.getArtist(keyParam(req.body, 'key'));
      if (!combo) throw new ManageError('This artist no longer exists. Refresh the list.', 404);
      const candidates = combo.name.split(/\s+[xX]\s+/).map((n) => normalizeName(n)).filter(Boolean);
      const stored = new Map((await store.getArtists(candidates)).map((a) => [a.key, a]));
      const halves = xHalves(combo, (k) => stored.get(k));
      if (halves.length < 2) throw new ManageError('This name has no " x " to split on.', 400);
      await runSameArtistRow(res, splitCleanupRow(combo, halves));
    } catch (err) {
      sameArtistError(res, err);
    }
  });
  router.post('/manage/canonical/same-artist/different', ownerOnly, async (req, res) => {
    try {
      const body = (req.body ?? {}) as { kind?: unknown; keys?: unknown };
      const kinds: SameArtistKind[] = ['id_collision', 'near_name', 'x_name'];
      if (!kinds.includes(body.kind as SameArtistKind)) throw new ManageError('kind must be id_collision, near_name or x_name.', 400);
      if (!Array.isArray(body.keys) || body.keys.length < 2 || body.keys.some((k) => typeof k !== 'string' || !k)) {
        throw new ManageError('keys must list at least two artists.', 400);
      }
      const pairs = notSamePairsFor({ kind: body.kind as SameArtistKind, keys: body.keys as string[] });
      await store.addArtistNotSame(pairs);
      res.json({ saved: pairs.length });
    } catch (err) {
      sameArtistError(res, err);
    }
  });
  // The approved series cleanup (docs/archive/series-cleanup.md): preview, then run, in batches of steps so one
  // request stays inside the call budget. Every change goes through its logged path and can be undone.
  const cleanupBatch = (q: Record<string, unknown>, max: number) => {
    const from = Number(q.from ?? 0);
    const count = Number(q.count ?? max);
    return {
      from: Number.isInteger(from) && from >= 0 ? from : 0,
      count: Number.isInteger(count) && count > 0 ? Math.min(count, max) : max,
    };
  };
  const CLEANUP_BY = { actor: 'system:series-cleanup', reason: 'Series cleanup approved by Charlie (docs/archive/series-cleanup.md, seriesCleanupPlan.ts)' };
  router.get('/manage/canonical/series-cleanup', ownerOnly, async (req, res) => {
    try {
      const batch = cleanupBatch(req.query as Record<string, unknown>, 20);
      const results = await runSeriesCleanup(store, SERIES_CLEANUP_PLAN, { ...CLEANUP_BY, apply: false, ...batch });
      res.json({ total: SERIES_CLEANUP_PLAN.length, results });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post('/manage/canonical/series-cleanup', ownerOnly, async (req, res) => {
    try {
      const batch = cleanupBatch((req.body ?? {}) as Record<string, unknown>, 3);
      const results = await runSeriesCleanup(store, SERIES_CLEANUP_PLAN, { ...CLEANUP_BY, apply: true, ...batch });
      res.json({ total: SERIES_CLEANUP_PLAN.length, results });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Series health (docs/specs/series-sync.md, Rule 2): issues with one offer each, read-only; a fix is the owner's tap.
  // Editions that look like one night stored twice (same day, same venue). Read only; the merge is a separate tap.
  router.get('/manage/canonical/edition-duplicates', ownerOnly, async (_req, res) => {
    try {
      const { editionDuplicates } = await import('./editionHealth');
      res.json({ groups: await editionDuplicates(store) });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Shows that name a venue but are not tied to its venue record. GET lists them; POST ties each one that matches an
  // existing venue (logged, undoable) and lists the rest. With create, the named shows get new venue records.
  router.get('/manage/canonical/venue-ties', ownerOnly, async (_req, res) => {
    try {
      const { untiedEditions } = await import('./editionHealth');
      res.json({ editions: await untiedEditions(store) });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/venue-ties', ownerOnly, async (req, res) => {
    try {
      const { tieUntiedEditions } = await import('./editionHealth');
      const body = (req.body ?? {}) as { create?: unknown; ids?: unknown };
      const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string').slice(0, 50) : undefined;
      res.json(await tieUntiedEditions(store, { create: body.create === true, ...(ids ? { ids } : {}) }));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Set notes that name no set type (docs/specs/special-set-types.md). GET lists them; POST fixes one act:
  // fix 'clear' removes the note, 'show' keeps it as a Named show. Logged and undoable.
  router.get('/manage/canonical/set-notes', ownerOnly, async (_req, res) => {
    try {
      const { setNotesToFix } = await import('./setHealth');
      res.json({ notes: await setNotesToFix(store) });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/set-notes/fix', ownerOnly, async (req, res) => {
    try {
      const fix = req.body?.fix === 'show' ? 'show' : req.body?.fix === 'clear' ? 'clear' : null;
      const editionId = String(req.body?.editionId ?? '');
      const artistKey = String(req.body?.artistKey ?? '');
      if (!fix || !editionId || !artistKey) return res.status(400).json({ error: 'Which act, and which fix?' });
      const slotId = typeof req.body?.slotId === 'string' && req.body.slotId ? String(req.body.slotId) : undefined;
      const { fixSetNote } = await import('./setHealth');
      const r = await fixSetNote(store, { editionId, artistKey, slotId, fix });
      if (!r.ok) return res.status(r.status).json({ error: r.error });
      res.json({ ok: true });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Tour nights named after the tour (docs/specs/tour-names.md). GET previews; POST renames the ones the app made,
  // a budget's worth per request (logged, undoable), and says how many are left.
  router.get('/manage/canonical/tour-night-names', ownerOnly, async (_req, res) => {
    try {
      const { tourNightRenames } = await import('./tourNames');
      res.json(await tourNightRenames(store));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/tour-night-names', ownerOnly, async (_req, res) => {
    try {
      const { renameTourNights } = await import('./tourNames');
      res.json(await renameTourNights(store));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Tour list upload (docs/specs/tour-names.md): { text, apply? }. Without apply, a preview; with it, moves and renames
  // a budget's worth of nights and hands back the lines left to send again.
  router.post('/manage/canonical/tour-list', ownerOnly, async (req, res) => {
    try {
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      if (!text.trim()) return res.status(400).json({ error: 'Pick a tour list file first.' });
      const { applyTourList, previewTourList } = await import('./tourNamesImport');
      res.json(req.body?.apply === true ? await applyTourList(store, text) : await previewTourList(store, text));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Preview & apply cleanup for artist-named brands (docs/specs/event-taxonomy-and-hierarchy.md).
  router.get('/manage/canonical/artist-brand-cleanup', ownerOnly, async (_req, res) => {
    try {
      const db = getSupabaseClient();
      if (!db) return res.status(503).json({ error: 'Brands need the database to be configured.' });
      res.json(await previewArtistBrandCleanup(store, createSupabaseBrandStore(db)));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/artist-brand-cleanup', ownerOnly, async (req, res) => {
    try {
      const db = getSupabaseClient();
      if (!db) return res.status(503).json({ error: 'Brands need the database to be configured.' });
      const brandIds = Array.isArray(req.body?.brandIds)
        ? req.body.brandIds.filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0)
        : [];
      res.json(await applyArtistBrandCleanup(store, createSupabaseBrandStore(db), brandIds));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Chunked, undoable Fill Headliners backfill for standalone event_editions (Manage > Tools, owner only).
  router.get('/manage/canonical/headliner-fill', ownerOnly, async (_req, res) => {
    try {
      res.json(await previewHeadlinerFill(store));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/headliner-fill', ownerOnly, async (req, res) => {
    try {
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      const items: HeadlinerFillApplyItem[] = rawItems
        .filter((x: unknown): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x: Record<string, unknown>) => ({
          editionId: typeof x.editionId === 'string' ? x.editionId : '',
          artistKeys: Array.isArray(x.artistKeys) ? x.artistKeys.filter((k): k is string => typeof k === 'string') : [],
        }));
      res.json(await applyHeadlinerFill(store, items));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/manage/canonical/series-health', ownerOnly, async (_req, res) => {
    try {
      res.json({ issues: await seriesHealth(store) });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post('/manage/canonical/series-health/fix', ownerOnly, async (req, res) => {
    try {
      const id = (req.body ?? {}).id;
      if (typeof id !== 'string' || !id) return res.status(400).json({ error: 'Which issue?' });
      const results = await fixSeriesIssue(store, id, 'owner');
      if (!results) return res.status(409).json({ error: 'That issue is already fixed or has changed. Refresh to see the current list.' });
      res.json({ results });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Fill Formats (docs/specs/format-and-badges.md): preview the code-rule guesses for editions with an empty
  // Format, then apply a few per request (FORMAT_FILL_BATCH) so each stays inside the Workers Free budget.
  router.get('/manage/canonical/format-fill', ownerOnly, async (_req, res) => {
    try {
      const { planFormatFill } = await import('../events/formatFill');
      res.json(await planFormatFill(store));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/format-fill', ownerOnly, async (req, res) => {
    try {
      const { applyFormatFill, FORMAT_FILL_BATCH } = await import('../events/formatFill');
      const raw = (req.body ?? {}).editionIds;
      const editionIds = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(0, FORMAT_FILL_BATCH) : [];
      if (!editionIds.length) return res.status(400).json({ error: 'editionIds is required.' });
      res.json(await applyFormatFill(store, { editionIds }));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Shared venue default Format and Setting (0086, docs/specs/format-and-badges.md).
  router.get('/manage/canonical/venue-format', ownerOnly, async (req, res) => {
    try {
      const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
      if (!name) return res.status(400).json({ error: 'name is required.' });
      const venues = await store.listVenuesByAlias(normalizeName(name));
      const editions = venues.length && store.listEditionsByVenueIds ? await store.listEditionsByVenueIds(venues.map((v) => v.id)) : [];
      const usedIds = new Set(editions.map((e) => e.venueId));
      const activeVenues = venues.length > 1 ? venues.filter((v) => usedIds.has(v.id)) : venues;
      res.json({ venues: activeVenues.length ? activeVenues : venues, editions });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Owner-only shared editions for any Manage record (venue, place, artist, series).
  router.get('/manage/canonical/entity-editions', ownerOnly, async (req, res) => {
    try {
      const kind = typeof req.query.kind === 'string' ? req.query.kind.trim() : '';
      const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
      const city = typeof req.query.city === 'string' ? req.query.city.trim() : '';
      const region = typeof req.query.region === 'string' ? req.query.region.trim() : undefined;
      const country = typeof req.query.country === 'string' ? req.query.country.trim() : undefined;
      if (kind === 'venue') {
        if (!name) return res.status(400).json({ error: 'name is required.' });
        const venues = await store.listVenuesByAlias(normalizeName(name));
        const editions = venues.length && store.listEditionsByVenueIds ? await store.listEditionsByVenueIds(venues.map((v) => v.id)) : [];
        return res.json({ editions });
      }
      if (kind === 'place') {
        const targetCity = city || name;
        if (!targetCity) return res.status(400).json({ error: 'city is required.' });
        const editions = store.listEditionsByPlace ? await store.listEditionsByPlace({ city: targetCity, region, country }) : [];
        return res.json({ editions });
      }
      if (kind === 'artist') {
        if (!name) return res.status(400).json({ error: 'name is required.' });
        const editions = store.listEditionsByArtistKey ? await store.listEditionsByArtistKey(normalizeName(name)) : [];
        return res.json({ editions });
      }
      if (kind === 'series') {
        if (!name) return res.status(400).json({ error: 'name is required.' });
        const want = normalizeName(name);
        const seriesList = await store.listSeries({ query: name, limit: 50 });
        const slugs = seriesList
          .filter((s) => normalizeName(s.name) === want || (s.aliases ?? []).some((a) => normalizeName(a) === want))
          .map((s) => s.slug);
        if (!slugs.length && want) slugs.push(want.replace(/\s+/g, '-'));
        const editions = slugs.length && store.listEditionsBySeriesSlugs ? await store.listEditionsBySeriesSlugs(slugs) : [];
        return res.json({ editions });
      }
      return res.status(400).json({ error: 'Unsupported kind.' });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Owner-only catalog summaries for merging Global Editions into Manage > Places and Manage > Venues.
  router.get('/manage/canonical/places-and-venues', ownerOnly, async (_req, res) => {
    try {
      const combined = (store as { listCatalogPlacesAndVenues?: () => Promise<{ places: unknown[]; venues: unknown[] }> }).listCatalogPlacesAndVenues;
      const payload = combined
        ? await combined.call(store)
        : {
            places: store.listCatalogPlaceSummaries ? await store.listCatalogPlaceSummaries() : [],
            venues: store.listCatalogVenueSummaries ? await store.listCatalogVenueSummaries() : [],
          };
      res.set('Cache-Control', 'private, max-age=300');
      res.json(payload);
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Owner-only Place cleanup & merge across canonical event_editions (logged, undoable).
  router.get('/manage/canonical/place-cleanup', ownerOnly, async (_req, res) => {
    try {
      const { planPlaceCleanup } = await import('../canon/placeCleanup');
      res.json(await planPlaceCleanup(store));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/place-cleanup', ownerOnly, async (req, res) => {
    try {
      const { applyPlaceCleanup } = await import('../canon/placeCleanup');
      const ids = Array.isArray(req.body?.editionIds)
        ? req.body.editionIds.filter((x: unknown): x is string => typeof x === 'string')
        : undefined;
      res.json(await applyPlaceCleanup(store, ids));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/place-merge', ownerOnly, async (req, res) => {
    try {
      const { applyPlaceMerge } = await import('../canon/placeCleanup');
      const from = req.body?.from;
      const into = req.body?.into;
      if (!from?.city || !into?.city) return res.status(400).json({ error: 'Both from and into places require a city.' });
      res.json(await applyPlaceMerge(store, from, into));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/venue-format', ownerOnly, async (req, res) => {
    try {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const venueId = typeof b.venueId === 'string' ? b.venueId.trim() : '';
      if (!venueId) return res.status(400).json({ error: 'venueId is required.' });
      const { isFormatKey } = await import('../../shared/formats');
      const { regionCode } = await import('../events/regions');
      const SETTINGS = new Set(['indoor', 'outdoor', 'rooftop', 'water']);
      const patch: { defaultFormat?: string | null; setting?: 'indoor' | 'outdoor' | 'rooftop' | 'water' | null; region?: string | null } = {};
      if ('defaultFormat' in b) {
        if (b.defaultFormat === null || b.defaultFormat === '') patch.defaultFormat = null;
        else if (typeof b.defaultFormat === 'string' && isFormatKey(b.defaultFormat)) patch.defaultFormat = b.defaultFormat;
        else return res.status(400).json({ error: 'That is not a Format on the list.' });
      }
      if ('setting' in b) {
        if (b.setting === null || b.setting === '') patch.setting = null;
        else if (typeof b.setting === 'string' && SETTINGS.has(b.setting)) patch.setting = b.setting as 'indoor' | 'outdoor' | 'rooftop' | 'water';
        else return res.status(400).json({ error: 'That is not a valid Setting.' });
      }
      if ('region' in b) {
        if (b.region === null || b.region === '') patch.region = null;
        else if (typeof b.region === 'string') {
          const trimmed = b.region.trim();
          if (trimmed.length > 60) return res.status(400).json({ error: 'State / Region is too long.' });
          patch.region = trimmed ? (regionCode(trimmed) ?? trimmed) : null;
        } else return res.status(400).json({ error: 'That is not a valid State / Region.' });
      }
      if (!store.updateVenueFormat) return res.status(501).json({ error: 'Venue format update is not supported by this store.' });
      const venue = await store.updateVenueFormat(venueId, patch);
      if (!venue) return res.status(404).json({ error: 'That venue was not found.' });
      res.json({ venue });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/manage/canonical/venue-format-seed', ownerOnly, async (_req, res) => {
    try {
      const { planVenueFormatSeed } = await import('../canon/venueFormatSeed');
      res.json(await planVenueFormatSeed(store));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/venue-format-seed', ownerOnly, async (req, res) => {
    try {
      const { applyVenueFormatSeed } = await import('../canon/venueFormatSeed');
      const b = (req.body ?? {}) as { venueIds?: unknown; cleanupStandaloneSettingLabels?: unknown };
      const venueIds = Array.isArray(b.venueIds) ? b.venueIds.filter((x): x is string => typeof x === 'string') : undefined;
      res.json(await applyVenueFormatSeed(store, { venueIds, cleanupStandaloneSettingLabels: Boolean(b.cleanupStandaloneSettingLabels) }));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Bulk fill of editions' empty city, state and country from their own "City, ST" text and their venue's one known
  // location (docs/specs/venue-location-fill.md). Preview, then apply; each write is logged and can be undone.
  router.get('/manage/canonical/venue-fill', ownerOnly, async (_req, res) => {
    try {
      res.json(await planVenueFill(store));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/venue-fill', ownerOnly, async (req, res) => {
    try {
      const body = (req.body ?? {}) as { editionIds?: unknown; picks?: unknown };
      const editionIds = Array.isArray(body.editionIds) ? body.editionIds.filter((x): x is string => typeof x === 'string').slice(0, 500) : [];
      const picks = Array.isArray(body.picks)
        ? body.picks
            .filter((p: any) => p && typeof p.editionId === 'string' && p.location && typeof p.location.city === 'string')
            .slice(0, 500)
            .map((p: any) => ({
              editionId: p.editionId as string,
              location: {
                city: String(p.location.city),
                ...(typeof p.location.region === 'string' ? { region: p.location.region } : {}),
                ...(typeof p.location.country === 'string' ? { country: p.location.country } : {}),
              },
            }))
        : [];
      if (!editionIds.length && !picks.length) return res.status(400).json({ error: 'editionIds or picks is required.' });
      const result = await applyVenueFill(store, { editionIds, picks });
      // Inferences for venues with several places never fail the fill.
      let inferred: Awaited<ReturnType<typeof inferVenuePlaces>>['inferred'] = [];
      try {
        inferred = (await inferVenuePlaces(store)).inferred;
      } catch (err) {
        console.error('venue infer failed', err);
      }
      res.json({ ...result, inferred });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Duplicate shared venues (plan 73.2, venueMerge.ts): the groups, then a merge of one group per request. Each
  // edition move goes through writeEdition, so it is logged and can be undone. `left` > 0 means ask again.
  router.get('/manage/canonical/venue-merges', ownerOnly, async (_req, res) => {
    try {
      res.json({ groups: await planVenueMerges(store) });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/venue-merges', ownerOnly, async (req, res) => {
    try {
      const body = (req.body ?? {}) as { keepId?: unknown; dropIds?: unknown };
      const keepId = typeof body.keepId === 'string' ? body.keepId : '';
      const dropIds = Array.isArray(body.dropIds) ? body.dropIds.filter((x): x is string => typeof x === 'string').slice(0, 20) : [];
      if (!keepId) return res.status(400).json({ error: 'keepId is required.' });
      res.json(await applyVenueMerge(store, { keepId, dropIds }));
    } catch (err) {
      if (err instanceof VenueMergeError) return res.status(400).json({ error: err.message });
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Owner-only canonical sync when a personal venue is merged into another venue (personal or catalog-only).
  router.post('/manage/canonical/venue-merges/sync', ownerOnly, async (req, res) => {
    try {
      const body = (req.body ?? {}) as { fromName?: unknown; intoName?: unknown; keepId?: unknown };
      const fromName = typeof body.fromName === 'string' ? body.fromName.trim() : '';
      const intoName = typeof body.intoName === 'string' ? body.intoName.trim() : '';
      const keepId = typeof body.keepId === 'string' && body.keepId.trim() ? body.keepId.trim() : undefined;
      if (!fromName || !intoName) return res.status(400).json({ error: 'fromName and intoName are required.' });
      res.json(await syncCanonicalVenueMerge(store, { fromName, intoName, keepId }));
    } catch (err) {
      if (err instanceof VenueMergeError) return res.status(400).json({ error: err.message });
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Inferred values on shared editions, for the owner's review in Fill gaps (docs/specs/inferred-values.md).
  router.get('/manage/inferences', ownerOnly, async (_req, res) => {
    try {
      const rows = await store.listActiveInferences();
      // One edition read and one vote read for the whole list.
      const editionIds = [...new Set(rows.map((r) => r.editionId))];
      const editions = editionIds.length ? await store.getEditions(editionIds) : [];
      const names = new Map(editions.map((e) => [e.id, e.name ?? '']));
      const votes = rows.length ? await store.listInferenceVotesFor(rows.map((r) => r.id)) : [];
      const inferences = rows.map((inf) => ({
        ...inf,
        editionName: names.get(inf.editionId) ?? '',
        votes: new Set(votes.filter((v) => v.inferenceId === inf.id).map((v) => v.memberId)).size,
      }));
      res.json({ inferences });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/inferences/:id/confirm', ownerOnly, async (req, res) => {
    try {
      const r = await confirmInference(store, String(req.params.id), 'owner');
      if (!r.ok) return res.status(409).json({ error: r.reason });
      res.json({ inference: r.inference });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/inferences/:id/reject', ownerOnly, async (req, res) => {
    try {
      const r = await rejectReviewedInference(store, String(req.params.id), 'owner');
      if (!r.ok) return res.status(409).json({ error: r.reason });
      res.json({ rows: r.rows });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/manage/canonical/series/:slug/editions', ownerOnly, async (req, res) => {
    try {
      const slug = String(req.params.slug);
      const series = await store.getSeries(slug);
      if (!series) throw new ManageError('No such series.', 404);
      const headers = await store.listEditionHeaders({ seriesSlug: slug, limit: CANONICAL_EDITION_LIMIT });
      const facts = headers.length ? await store.editionLineupFacts(headers.map((h) => h.id)) : {};
      const editions = headers
        .map((h) => ({ ...summarizeEdition(h), performanceCount: facts[h.id]?.acts ?? 0 }))
        .sort((a, b) => b.year - a.year || a.name.localeCompare(b.name));
      res.json({ series, editions });
    } catch (err) {
      if (err instanceof ManageError) return res.status(err.status).json({ error: err.message, conflict: err.conflict });
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Detail views (owner only): one edition with its acts, one artist with the editions they appear in.
  router.get(
    '/manage/canonical/editions/:id',
    ownerOnly,
    manage(async (req) => {
      const edition = await store.getEdition(req.params.id);
      if (!edition) throw new ManageError('No such edition.', 404);
      return { edition };
    }),
  );
  router.get(
    '/manage/canonical/artists/:key',
    ownerOnly,
    manage(async (req) => {
      const key = String(req.params.key);
      const getPortrait = async (): Promise<ArtistPortrait | null> => {
        if (typeof store.getArtistPortrait !== 'function') return null;
        try {
          return await store.getArtistPortrait(key);
        } catch (err) {
          console.warn('entitiesRouter: getArtistPortrait failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
          return null;
        }
      };
      const getTours = async () => {
        if (typeof store.listSeriesByArtistKey !== 'function') return [];
        try {
          const list = await store.listSeriesByArtistKey(key);
          return list.map((s) => ({ slug: s.slug, name: s.name, kind: s.kind, qualifier: s.qualifier }));
        } catch (err) {
          console.warn('entitiesRouter: listSeriesByArtistKey failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
          return [];
        }
      };
      const getBrands = async () => {
        const db = getSupabaseClient();
        if (!db) return [];
        try {
          const bStore = createSupabaseBrandStore(db);
          if (typeof bStore.listBrandsByArtistKey !== 'function') return [];
          const list = await bStore.listBrandsByArtistKey(key);
          return list.map((b) => ({ id: b.id, name: b.name }));
        } catch (err) {
          console.warn('entitiesRouter: listBrandsByArtistKey failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
          return [];
        }
      };
      const [artist, artistRefs, ownerNames, communityCounts, aliases, portrait, tours, brands] = await Promise.all([
        store.getArtist(key),
        store.listEditionArtistRefs({ artistKey: key }),
        store.listSeenArtistNames(),
        store.communityCounts(),
        store.getAliases(),
        getPortrait(),
        getTours(),
        getBrands(),
      ]);
      const matchingOwnerNames = ownerNames.filter((n) => normalizeName(n) === key);
      if (!artist && !matchingOwnerNames.length) throw new ManageError('No such artist.', 404);
      const editionIds = [...new Set(artistRefs.map((r) => r.editionId))];
      const headers = editionIds.length ? await store.getEditionHeaders(editionIds) : [];
      const verifiedIds = new Set(headers.filter((h) => isVerifiedStatus(h.status)).map((h) => h.id));
      const verifiedRefs = artistRefs.filter((r) => verifiedIds.has(r.editionId));
      const row = withAkas(
        unifyArtists({
          canonical: artist ? [artist] : [],
          ownerNames: matchingOwnerNames,
          artistRefs: verifiedRefs,
          communityCounts,
        }),
        aliases,
      ).find((a) => a.key === key);
      if (!row) throw new ManageError('No such artist.', 404);
      return { artist: row, appearances: appearancesFromRefs(headers, artistRefs, key), portrait, tours, brands };
    }),
  );
  // Catalog artists as records (GA3): rename, merge, AKAs. Each one writes a history entry, so Undo works.
  router.patch(
    '/manage/canonical/artists/:key',
    ownerOnly,
    manage(async (req) => ({ entry: await renameArtist(store, String(req.params.key), req.body?.name) })),
  );
  router.post(
    '/manage/canonical/artists/:key/merge',
    ownerOnly,
    manage(async (req) => ({ entry: await mergeArtists(store, String(req.params.key), String(req.body?.into ?? '')) })),
  );
  router.post(
    '/manage/canonical/artists/:key/aliases',
    ownerOnly,
    manage(async (req) => ({ entry: await addArtistAka(store, String(req.params.key), req.body?.name) })),
  );
  // The AKA in the body, or in ?name= for clients that cannot send a body with DELETE.
  router.delete(
    '/manage/canonical/artists/:key/aliases',
    ownerOnly,
    manage(async (req) => ({ entry: await removeArtistAka(store, String(req.params.key), req.body?.name ?? req.query.name) })),
  );
  // Preview (writes nothing): the plan's operation, impact counts and an opaque fingerprint of the rows it relies on.
  router.post(
    '/manage/canonical/artists/:key/preview',
    ownerOnly,
    manage(async (req) => {
      const { input } = artistChangeBody(req.body, false);
      const plan = await planArtistChange(store, String(req.params.key), input);
      const previewFingerprint = await store.canonicalArtistFingerprint(plan.entry);
      return { operation: plan.operation, impact: plan.impact, previewFingerprint };
    }),
  );
  // Apply: the plan is recomputed here from the body (never taken from the client). The store checks the
  // fingerprint in the same transaction as the write; a mismatch is a 409 and writes nothing.
  router.post(
    '/manage/canonical/artists/:key/apply',
    ownerOnly,
    manage(async (req) => {
      const { input, previewFingerprint } = artistChangeBody(req.body, true);
      const plan = await planArtistChange(store, String(req.params.key), input);
      try {
        const applied = await store.applyCanonicalArtistChange(plan.entry, previewFingerprint as string);
        return {
          entry: { id: applied.id, operation: applied.operation, summary: plan.summary, at: plan.at },
          communityNameKeysAffected: plan.impact.communityNameKeysAffected,
        };
      } catch (err) {
        if (err instanceof CanonicalStoreError && err.code === 'stale') throw new ManageError(PREVIEW_STALE, 409);
        if (err instanceof CanonicalStoreError && err.code === 'forbidden') throw new ManageError('Only the owner can do this.', 403);
        throw err;
      }
    }),
  );
  router.get(
    '/manage/canonical/artists',
    ownerOnly,
    manage(async () => {
      const listPortraits = async (): Promise<ArtistPortrait[]> => {
        if (typeof store.listArtistPortraits !== 'function') return [];
        try {
          return await store.listArtistPortraits();
        } catch (err) {
          console.warn('entitiesRouter: listArtistPortraits failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
          return [];
        }
      };
      const loadEditionCounts = async () =>
        typeof store.verifiedArtistEditionCounts === 'function'
          ? { editionCounts: await store.verifiedArtistEditionCounts() }
          : { artistRefs: await store.listEditionArtistRefs({ verifiedOnly: true }) };
      const [canonical, countsInput, ownerNames, communityCounts, aliases, portraits] = await Promise.all([
        store.listArtists(),
        loadEditionCounts(),
        store.listSeenArtistNames(),
        store.communityCounts(),
        store.getAliases(),
        listPortraits(),
      ]);
      const portraitByKey = new Map(portraits.map((p) => [p.artistKey, p]));
      const artists = withAkas(unifyArtists({ canonical, ownerNames, ...countsInput, communityCounts }), aliases).map((a) => {
        const p = portraitByKey.get(a.key);
        if (!p) return a;
        return {
          ...a,
          portrait: {
            portraitStatus: p.portraitStatus,
            ...(p.portraitSource ? { portraitSource: p.portraitSource } : {}),
            ...(p.portraitKey ? { portraitKey: p.portraitKey } : {}),
            ...(p.portraitKey96 ? { portraitKey96: p.portraitKey96 } : {}),
            portraitLocked: p.portraitLocked,
            ...(p.portraitError ? { portraitError: p.portraitError } : {}),
          },
        };
      });
      const eligibleKeys = canonical.filter((a) => Boolean(a.mbid)).map((a) => a.key);
      const portraitHealth = computePortraitHealthCounts(eligibleKeys, portraits);
      return { artists, portraitHealth };
    }),
  );
  router.get(
    '/manage/canonical/editions',
    ownerOnly,
    manage(async (req) => {
      const status = ['all', 'verified', 'confirmed', 'provisional', 'draft'].includes(req.query.status) ? (req.query.status as EditionStatusFilter) : 'all';
      // Paging is opt-in: without offset/limit the response is the first CANONICAL_EDITION_LIMIT rows, as before.
      const rawOffset = typeof req.query.offset === 'string' ? Number(req.query.offset) : NaN;
      const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
      const sort = req.query.sort === 'az' || req.query.sort === 'za' ? (req.query.sort as 'az' | 'za') : 'recent';
      const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : NaN;
      const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.floor(rawLimit))) : CANONICAL_EDITION_LIMIT;
      const page = await store.listCanonicalEditionsPage({
        query: typeof req.query.query === 'string' ? req.query.query : '',
        status,
        limit,
        offset,
        sort,
      });
      // The store already filtered and sorted the page; keep its order (listCanonicalEditions would re-sort by year).
      return { editions: page.editions.map(summarizeEdition), total: page.total, hasMore: page.hasMore, offset };
    }),
  );

  // Owner only. Keyset paging on (createdAt, id) descending; nextCursor is null on the last page.
  router.get(
    '/manage/canonical/changes',
    ownerOnly,
    manage(async (req) => {
      const cursor = typeof req.query.cursor === 'string' && req.query.cursor !== '' ? req.query.cursor : null;
      try {
        const page = await store.listCanonicalHistoryPage({ limit: CHANGES_PAGE, cursor });
        return { changes: page.entries.map(changeRow), nextCursor: page.nextCursor, hasMore: page.nextCursor !== null };
      } catch (err) {
        if (err instanceof CanonicalHistoryCursorError) throw new ManageError('That page of changes is out of date. Reload the list.', 400);
        throw err;
      }
    }),
  );
  router.get(
    '/entities',
    manage(async () => {
      const [entities, aliases, links] = await Promise.all([store.listEntities(), store.listEntityAliases(), store.listEntityLinks()]);
      return { entities, aliases, links, duplicates: possibleDuplicates(entities).map((g) => g.map((e) => e.id)) };
    }),
  );
  // Data health: venues whose events use more than one city, and look-alikes.
  router.get(
    '/entities/health',
    manage(async () => ({
      venuePlaces: await venuePlaceConflicts(store),
      duplicates: possibleDuplicates(await store.listEntities()).map((g) => g.map((e) => e.id)),
    })),
  );
  router.post('/entities/venues/places', manage(async () => ({ entry: await linkVenuePlaces(store) })));
  router.get('/entities/history', manage(async () => ({ history: await store.listEntityHistory(50) })));
  // Undoes a Manage change or a catalog artist change (canonicalManage.ts).
  router.post('/entities/history/:id/undo', manage((req) => undoHistory(store, req.params.id)));
  router.post('/entities', manage((req) => createEntity(store, req.body?.kind, req.body?.name, undefined, req.body?.group)));
  router.patch('/entities/:id', manage(async (req) => ({ entry: await renameEntity(store, req.params.id, req.body?.name) })));
  router.patch('/entities/:id/person', manage(async (req) => ({ entry: await updatePerson(store, req.params.id, req.body ?? {}) })));
  router.patch('/entities/:id/attrs', manage(async (req) => ({ entry: await updateAttrs(store, req.params.id, req.body ?? {}) })));
  router.post('/entities/:id/merge', manage(async (req) => ({ entry: await mergeEntity(store, req.params.id, String(req.body?.into ?? '')) })));
  router.post('/entities/:id/aliases', manage(async (req) => ({ entry: await addAlias(store, req.params.id, req.body?.name) })));
  router.post('/entities/:id/aliases/remove', manage(async (req) => ({ entry: await removeAlias(store, req.params.id, req.body?.name) })));
  router.post(
    '/entities/:id/links',
    manage(async (req) => ({ entry: await addLink(store, req.params.id, String(req.body?.to ?? ''), req.body?.role) })),
  );
  router.post(
    '/entities/:id/links/remove',
    manage(async (req) => ({ entry: await removeLink(store, req.params.id, String(req.body?.to ?? ''), req.body?.role) })),
  );

  // Multi-artist collaboration / group project aliases
  router.get('/collaborations', async (_req, res) => {
    try {
      const { listCollaborations, withProposals } = await import('./collaborations');
      const verified = await listCollaborations(store);
      let open: Awaited<ReturnType<typeof store.listReviewItems>> = [];
      try {
        open = await store.listReviewItems({ status: 'open', kind: 'group_project' });
      } catch (err) {
        // Before migration 0079 the kind is not allowed yet; show verified rows only.
        logServerError('entitiesRouter', err);
      }
      res.json(withProposals(verified, open));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Owner saves a group project as before. A signed-in member proposes one: a Provisional review item for the owner.
  router.post('/collaborations', (_req: any, res: Response, next: () => void) =>
    currentMember() ? next() : res.status(401).json({ error: 'Sign in to add a group project.' }), async (req, res) => {
    try {
      const { saveCollaboration, groupProposalInput } = await import('./collaborations');
      if (isOwner(currentMember())) {
        res.json(await saveCollaboration(store, req.body ?? {}));
        return;
      }
      if (req.body?.oldAlias) return res.status(403).json({ error: 'Only the owner can edit a group project.' });
      const input = groupProposalInput(req.body ?? {});
      const norm = normalizeName(input.alias);
      const aliases = await store.getAliases();
      if (aliases[norm]) return res.status(409).json({ error: 'That group project already exists.' });
      const open = (await store.listReviewItems({ status: 'open', kind: 'group_project' })).find(
        (r) => normalizeName(String((r.payload as { alias?: unknown }).alias ?? '')) === norm,
      );
      if (open) return res.json({ ok: true, proposed: true, duplicate: true, id: open.id });
      const item = await store.addReviewItem({
        kind: 'group_project',
        payload: { alias: input.alias, partners: input.partners },
      });
      res.json({ ok: true, proposed: true, duplicate: false, id: item.id });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Owner approves a member's group project proposal: the existing save runs, then the item closes.
  router.post('/collaborations/proposals/:id/approve', ownerOnly, async (req, res) => {
    try {
      const { saveCollaboration } = await import('./collaborations');
      const rawItem = store.getReviewItem
        ? await store.getReviewItem(String(req.params.id))
        : (await store.listReviewItems({ kind: 'group_project' })).find((r) => r.id === String(req.params.id));
      const item = rawItem && rawItem.kind === 'group_project' ? rawItem : undefined;
      if (!item) return res.status(404).json({ error: 'No such proposal.' });
      if (item.status !== 'open') return res.status(409).json({ error: 'That proposal is already closed.' });
      const p = item.payload as { alias?: unknown; partners?: unknown };
      const saved = await saveCollaboration(store, {
        alias: String(p.alias ?? ''),
        partners: Array.isArray(p.partners) ? p.partners.map((x) => String(x)) : [],
      });
      await store.resolveReviewItem(item.id, 'owner', 'promoted');
      res.json(saved);
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(err instanceof Error && /required/.test(err.message) ? 400 : 500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/collaborations/:alias', ownerOnly, async (req, res) => {
    try {
      const { removeCollaboration } = await import('./collaborations');
      res.json(await removeCollaboration(store, String(req.params.alias)));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Brands under organizations (Global Editions). Owner only.
  router.use(brandsRouter({ isOwner: () => isOwner(currentMember()) }));
  return router;
}
