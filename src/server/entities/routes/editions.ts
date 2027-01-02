import { Response, Router } from 'express';
import { applyHeadlinerFill, previewHeadlinerFill, type HeadlinerFillApplyItem } from '../headlinerFill';
import { InputError } from '../../lineup/pipeline';
import { logServerError } from '../../lineup/http';
import { researchEditionFacts } from '../../events/details';
import { EntityIntegrityError } from '../integrity';
import { CANONICAL_EDITION_LIMIT, EditionStatusFilter, summarizeEdition } from '../canonicalManage';
import { CanonicalHistoryCursorError, LineupStore } from '../../lineup/store/types';
import { currentMember } from '../../auth/requestScope';
import {
  CanonicalInputError,
  EditionNotFoundError,
  confirmCanonicalEdition,
  editEditionFacts,
  mergeCanonicalEditions,
  parseCanonicalInput,
  parseEditionFacts,
} from '../../lineup/canonicalIngest';
import { addEditionAct, ownerVerifyEdition } from '../../canon/editions';
import { confirmInference, rejectReviewedInference } from '../../canon/inferenceReview';
import { lineupProposalPayload, matchEditionName, offersForEditions, prepareCatalog } from '../../canon/nameArtists';
import { normalizeName } from '../../lineup/normalizeName';
import { ManageError } from '../manage';
import {
  CHANGES_PAGE,
  EntityRouteContext,
  NAME_MATCH_EDITION_LIMIT,
  changeRow,
  sendOccurrenceConflict,
} from './shared';

async function namedPlaceRemainders(s: LineupStore): Promise<Set<string>> {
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

export function registerEditionRoutes(router: Router, ctx: EntityRouteContext): void {
  const { deps, store, finders, ownerOnly, manage } = ctx;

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
      const { setEditionCancelled } = await import('../../canon/editionCancel');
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

  // Editions that look like one night stored twice (same day, same venue). Read only; the merge is a separate tap.
  router.get('/manage/canonical/edition-duplicates', ownerOnly, async (_req, res) => {
    try {
      const { editionDuplicates } = await import('../editionHealth');
      res.json({ groups: await editionDuplicates(store) });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Set notes that name no set type (docs/specs/special-set-types.md). GET lists them; POST fixes one act:
  // fix 'clear' removes the note, 'show' keeps it as a Named show. Logged and undoable.
  router.get('/manage/canonical/set-notes', ownerOnly, async (_req, res) => {
    try {
      const { setNotesToFix } = await import('../setHealth');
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
      const { fixSetNote } = await import('../setHealth');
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
      const { tourNightRenames } = await import('../tourNames');
      res.json(await tourNightRenames(store));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/tour-night-names', ownerOnly, async (_req, res) => {
    try {
      const { renameTourNights } = await import('../tourNames');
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
      const { applyTourList, previewTourList } = await import('../tourNamesImport');
      res.json(req.body?.apply === true ? await applyTourList(store, text) : await previewTourList(store, text));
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

  // Fill Formats (docs/specs/format-and-badges.md): preview the code-rule guesses for editions with an empty
  // Format, then apply a few per request (FORMAT_FILL_BATCH) so each stays inside the Workers Free budget.
  router.get('/manage/canonical/format-fill', ownerOnly, async (_req, res) => {
    try {
      const { planFormatFill } = await import('../../events/formatFill');
      res.json(await planFormatFill(store));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/format-fill', ownerOnly, async (req, res) => {
    try {
      const { applyFormatFill, FORMAT_FILL_BATCH } = await import('../../events/formatFill');
      const raw = (req.body ?? {}).editionIds;
      const editionIds = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(0, FORMAT_FILL_BATCH) : [];
      if (!editionIds.length) return res.status(400).json({ error: 'editionIds is required.' });
      res.json(await applyFormatFill(store, { editionIds }));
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

  // Detail views (owner only): one edition with its acts.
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
}
