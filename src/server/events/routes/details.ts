import { Router } from 'express';
import { startTrace } from '../../telemetry/trace';
import { InputError } from '../../lineup/pipeline';
import { BudgetExhausted, currentBudget, runReserved } from '../../lineup/budget';
import { redactSecrets } from '../../lineup/http';
import { dismissNearMatches, pickCandidate, researchCatalogFor, researchEvent, type DetailsLookupDiagnostics, type ResolutionOrigin } from '../details';
import { geminiReader, type ReaderInference } from '../detailsGemini';
import { parsePastedEventTextWithDiagnostics } from '../pasteEventText';
import { clearPendingResolutionOrigin, tagNextResolutionTelemetry } from '../activityLog';
import { isFormatKey } from '../../../shared/formats';
import { cityPoint, citySuggestions, placeGuess } from '../place';
import { ensureCaptured, loadTourSiblings, loadVenueFormats, resolveEvent } from '../inherit';
import { AcceptedBundleField, LoggedEvent } from '../types';
import { isVerifiedStatus } from '../../lineup/store/types';
import { ensureDraftEdition } from '../../canon/draftEdition';
import type { Edition } from '../../lineup/types';
import { editionCoversDate } from '../../canon/match';
import { parseEventInput } from '../parse';
import { isAhead } from '../attendance';
import { normalizeName } from '../../lineup/normalizeName';
import { lookupWeather } from '../weather';
import { storeReaderInferences } from '../../canon/inferences';
import { currentMember } from '../../auth/requestScope';
import { EventRouteContext } from './shared';

const RESOLUTION_ORIGINS = new Set<ResolutionOrigin>([
  'catalog_tier0',
  'structured',
  'fallback',
  'deep_page',
  'snippet',
  'pasted',
  'manual',
]);
const AFTERPARTY_TITLE_RE = /\b(after\s*party|afterparty|pre\s*party|preparty)\b/i;

export function registerDetailsRoutes(router: Router, ctx: EventRouteContext): void {
  const { deps, runner, finders, fail, load, saveEvent, completeEditionLink } = ctx;

  // Stage 1 research: structured sources and search results read in code,
  // finished within the request. { useGemini: true } (you chose "Look again
  // with Gemini") also has Gemini read the pages found.
  router.post('/events/:id/details', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      let reader;
      const inferred: ReaderInference[] = [];
      if (req.body?.useGemini === true) {
        if (!deps.reader) throw new InputError('Gemini is not set up on this server.');
        reader = geminiReader(deps.reader, event.id, deps.now, { onInferences: (list) => inferred.push(...list) });
      }
      const searchQuery = typeof req.body?.searchQuery === 'string' && req.body.searchQuery.trim() ? req.body.searchQuery.trim() : undefined;
      const trace = startTrace('research', { eventId: event.id });
      let diagnostics: DetailsLookupDiagnostics | undefined;
      const updated = await researchEvent(event, finders, deps.fetcher, deps.now(), reader, undefined, {
        trace,
        store: deps.store,
        onDiagnostics: (d) => { diagnostics = d; },
        ...(searchQuery ? { searchQuery } : {}),
      });
      try {
        await trace.finish(deps.store);
      } catch (err) {
        if (!(err instanceof BudgetExhausted)) throw err;
      }
      const saved = await runReserved(() => saveEvent(updated, event));
      // Reader inferences go to the shared edition, so only the owner (or a single-user install) writes them.
      const member = currentMember();
      if (inferred.length && saved.editionId && (!member || member.role === 'owner')) {
        try {
          const edition = await deps.store.getEdition(saved.editionId);
          if (edition) await storeReaderInferences(deps.store, edition, inferred);
        } catch (err) {
          console.warn('reader inferences not stored', err instanceof Error ? err.name : 'error');
        }
      }
      let responseEvent = saved;
      if (saved.editionId) {
        try {
          const edition = await runReserved(() =>
            deps.store.getEditionHeader ? deps.store.getEditionHeader(saved.editionId!) : deps.store.getEdition(saved.editionId!),
          );
          if (edition) {
            const venueFormats = await loadVenueFormats(deps.store, [edition]).catch(() => undefined);
            responseEvent = resolveEvent(saved, edition, venueFormats);
          }
        } catch (err) {
          if (!(err instanceof BudgetExhausted)) {
            console.warn('edition hydration skipped', err instanceof Error ? err.name : 'error');
          }
        }
      }
      if (diagnostics) {
        const used = currentBudget()?.used;
        if (typeof used === 'number') diagnostics.subrequestsUsed = used;
        console.log(JSON.stringify(diagnostics));
      }
      res.json({ event: responseEvent, ...(diagnostics ? { diagnostics } : {}) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Inline "Paste event / ticket text" escape hatch (copied AXS confirmations, RA blurbs, IG captions).
  // Extracts a chooseOnly candidate locally without writing pasted text to source_documents.
  router.post('/events/:id/details/paste', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      const raw = typeof req.body?.text === 'string' ? req.body.text : '';
      if (!raw.trim()) return res.status(400).json({ error: 'Paste some event or ticket text first.' });
      const { candidate: c, diagnostics } = parsePastedEventTextWithDiagnostics(raw, event.year);
      if (!c) {
        console.log(JSON.stringify(diagnostics));
        return res.status(400).json({ error: "Couldn't find a date, venue, or city in that text.", diagnostics });
      }
      const nowIso = deps.now().toISOString();
      const updated: LoggedEvent = {
        ...event,
        details: {
          ...event.details,
          status: 'choose',
          checkedAt: nowIso,
          candidates: [c, ...(event.details.candidates ?? [])],
          notes: [...(event.details.notes ?? []), `pasted: extracted ${c.sources[0].fields.join(', ')} from pasted text.`],
        },
        updatedAt: nowIso,
      };
      const saved = await saveEvent(updated, event);
      console.log(JSON.stringify(diagnostics));
      res.json({ event: saved, diagnostics });
    } catch (err) {
      fail(res, err);
    }
  });

  // Pick a suggestion ({ candidateId }), take some of its fields
  // ({ candidateId, fields }), apply an Enrichment Bundle, or dismiss them all ({}).
  router.post('/events/:id/details/pick', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      // "Keep mine": removes the near matches and changes nothing else.
      if (req.body?.keepMine === true) return res.json({ event: await saveEvent(dismissNearMatches(event, deps.now()), event) });
      const fields = Array.isArray(req.body?.fields) ? req.body.fields : undefined;
      const candidateId = typeof req.body?.candidateId === 'string' ? req.body.candidateId : undefined;
      const rawOrigin = typeof req.body?.resolutionOrigin === 'string' ? (req.body.resolutionOrigin as ResolutionOrigin) : undefined;
      const resolutionOrigin = rawOrigin && RESOLUTION_ORIGINS.has(rawOrigin) ? rawOrigin : undefined;
      const cand = candidateId ? event.details.candidates.find((x) => x.id === candidateId) : undefined;
      const isAfterparty =
        AFTERPARTY_TITLE_RE.test(event.name ?? '') ||
        cand?.inferredFormat?.format === 'afterparty' ||
        cand?.inferredFormat?.format === 'pre_party';
      const isTier23Origin = resolutionOrigin === 'snippet' || resolutionOrigin === 'pasted' || cand?.origin === 'snippet' || cand?.origin === 'pasted';
      const saveWithTelemetry = async (
        ev: LoggedEvent,
        acceptedFields?: AcceptedBundleField[],
        performersAddedCount?: number,
      ) => {
        if (resolutionOrigin || acceptedFields?.length) {
          tagNextResolutionTelemetry(ev.id, {
            resolutionOrigin: resolutionOrigin ?? 'structured',
            acceptedFields,
            performersAddedCount,
          });
        }
        try {
          return await saveEvent(ev, event);
        } finally {
          clearPendingResolutionOrigin(ev.id);
        }
      };

      const computeAcceptedFields = (before: LoggedEvent, after: LoggedEvent, performersAddedCount: number): AcceptedBundleField[] => {
        const out: AcceptedBundleField[] = [];
        if (after.startDate && after.startDate !== before.startDate) out.push('date');
        if (after.endDate && after.endDate !== before.endDate) out.push('endDate');
        if (after.venue && after.venue !== before.venue) out.push('venue');
        if (after.region && after.region !== before.region) out.push('region');
        if (after.format && after.format !== before.format) out.push('format');
        if (after.series && after.series !== before.series) out.push('series');
        if (performersAddedCount > 0) out.push('performers');
        return out;
      };

      // Apply optional personal Enrichment Bundle extras (format with replaceFormat guard,
      // series, endDate, region, and matched personal logged_event_sets via event.seen).
      // Never mutates event.name, captured.name, overrides.name, canonical_artists, or shared performances.
      const applyBundleExtras = (base: LoggedEvent): { event: LoggedEvent; performersAddedCount: number } => {
        let next: LoggedEvent = base;
        let performersAddedCount = 0;

        const rawEndDate = typeof req.body?.endDate === 'string' ? req.body.endDate.trim() : undefined;
        if (rawEndDate && /^\d{4}-\d{2}-\d{2}$/.test(rawEndDate) && !next.endDate) {
          next = { ...next, endDate: rawEndDate };
        }
        const rawRegion = typeof req.body?.region === 'string' ? req.body.region.trim() : undefined;
        if (rawRegion && !next.region) {
          next = { ...next, region: rawRegion };
        }
        const rawFormat = typeof req.body?.format === 'string' ? req.body.format.trim() : undefined;
        const replaceFormat = req.body?.replaceFormat === true;
        if (rawFormat && isFormatKey(rawFormat)) {
          if (event.format == null || event.format === '') {
            next = { ...next, format: rawFormat };
          } else if (event.format !== rawFormat && replaceFormat) {
            next = { ...next, format: rawFormat };
          }
          // If event.format === rawFormat, leave unchanged (omitted from acceptedFields).
          // If event.format differs and !replaceFormat, server guard ignores the overwrite.
        }
        const rawSeriesName =
          typeof req.body?.seriesName === 'string' && req.body.seriesName.trim()
            ? req.body.seriesName.trim()
            : cand?.seriesName?.trim();
        if (rawSeriesName && !next.series && !isAfterparty) {
          next = { ...next, series: rawSeriesName };
        }

        // Personal logged_event_sets staging (artist_key is NOT NULL in migration 0093,
        // so server ignores artistKey === null and never inserts into canonical_artists).
        if (Array.isArray(req.body?.performers) && req.body.performers.length > 0) {
          const existingSeen = Array.isArray(next.seen) ? [...next.seen] : [];
          const existingKeys = new Set(existingSeen.map((s) => normalizeName(s.key || s.name)).filter(Boolean));
          for (const item of req.body.performers) {
            if (!item || typeof item !== 'object') continue;
            const artistKey = typeof item.artistKey === 'string' ? item.artistKey.trim() : '';
            if (!artistKey) continue; // NOT NULL constraint on logged_event_sets.artist_key
            const normKey = normalizeName(artistKey);
            if (!normKey || existingKeys.has(normKey)) continue;
            const displayName = typeof item.rawName === 'string' && item.rawName.trim() ? item.rawName.trim() : artistKey;
            existingSeen.push({ key: normKey, name: displayName, from: 'lineup' });
            existingKeys.add(normKey);
            performersAddedCount += 1;
          }
          if (performersAddedCount > 0) {
            next = { ...next, seen: existingSeen };
          }
        }

        return { event: next, performersAddedCount };
      };

      // Tier 0/1 verified edition link only when NOT an afterparty and NOT a Tier 2/3 snippet/pasted origin.
      if (cand?.editionId && !fields?.length && !isAfterparty && !isTier23Origin) {
        const edition = await deps.store.getEdition(cand.editionId);
        if (!edition || !isVerifiedStatus(edition.status)) return res.status(404).json({ error: 'Edition not found.' });
        const base = ensureCaptured(event);
        const parsed = parseEventInput(base.input ?? '');
        const rawWeekend =
          base.weekend ??
          parsed.weekend ??
          (base.startDate ? editionCoversDate(edition, base.startDate).weekend : undefined);
        let weekend: number | undefined;
        if (rawWeekend !== undefined && Number.isInteger(rawWeekend) && rawWeekend >= 1 && rawWeekend <= 9) {
          if (edition.weekends && edition.weekends.length > 1) {
            if (edition.weekends.some((w) => w.weekend === rawWeekend)) weekend = rawWeekend;
          } else {
            weekend = rawWeekend;
          }
        }
        const nowIso = deps.now().toISOString();
        const linkedBase: LoggedEvent = {
          ...base,
          editionId: edition.id,
          overrides: {},
          ...(weekend !== undefined ? { weekend } : {}),
          details: { ...base.details, status: 'matched', candidates: [] },
          updatedAt: nowIso,
        };
        const { event: linkedDraft, performersAddedCount } = applyBundleExtras(linkedBase);
        if (!linkedDraft.attendance && isAhead(resolveEvent(linkedDraft, edition), nowIso.slice(0, 10))) {
          linkedDraft.attendance = 'planned';
        }
        const acceptedFields = computeAcceptedFields(event, linkedDraft, performersAddedCount);
        const saved = await saveWithTelemetry(linkedDraft, acceptedFields, performersAddedCount);
        const { event: shown, job } = await completeEditionLink(saved, edition);
        return res.json(job ? { event: shown, job } : { event: shown });
      }
      const picked = pickCandidate(event, candidateId, deps.now(), fields);
      const { event: updated, performersAddedCount } = applyBundleExtras(picked);
      const acceptedFields = computeAcceptedFields(event, updated, performersAddedCount);
      let stored = await saveWithTelemetry(updated, acceptedFields, performersAddedCount);
      // An unlinked event that now has a full start date from the picked candidate gets a draft shared edition,
      // matching PATCH /events/:id. A failure here never fails the pick.
      let edition: Edition | null = null;
      if (!stored.editionId && stored.startDate) {
        try {
          const d = await ensureDraftEdition(deps.store, stored, deps.now());
          if (d) {
            stored = await saveEvent(d.event, stored);
            edition = d.edition;
          }
        } catch (err) {
          console.warn('draft edition not made', err instanceof Error ? err.name : 'error');
        }
      }
      if (edition) {
        const [venueFormats, tourSiblings] = await Promise.all([
          loadVenueFormats(deps.store, [edition]),
          loadTourSiblings(deps.store, [edition]),
        ]);
        return res.json({ event: resolveEvent(stored, edition, venueFormats, tourSiblings) });
      }
      res.json({ event: stored });
    } catch (err) {
      fail(res, err);
    }
  });

  // Dismiss canonical series candidates and proceed with external Stage 1 research.
  router.post('/events/:id/details/dismiss-canon', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      const nowIso = deps.now().toISOString();
      const remaining = event.details.candidates.filter((c) => !c.editionId);
      const cleared: LoggedEvent = {
        ...event,
        details: {
          status: 'pending',
          candidates: remaining,
          notes: event.details.notes,
          skipCanon: true,
        },
        updatedAt: nowIso,
      };
      const saved = await saveEvent(cleared, event);
      const member = currentMember();
      if (runner.kickResearch) {
        try {
          await runner.kickResearch(
            saved.id,
            member ? { userId: member.userId, role: member.role === 'owner' ? 'owner' : 'member' } : undefined,
          );
          return res.json({ event: saved, research: 'queued' });
        } catch (err) {
          // Fall back to inline external research if queue dispatch fails.
          console.warn('eventsRouter: kickResearch queue fallback:', redactSecrets(err instanceof Error ? err.message : String(err)));
        }
      }
      const catalog = researchCatalogFor(
        member ? (member.role === 'owner' ? 'owner' : 'member') : undefined,
        member?.userId,
        deps.store,
      );
      const trace = startTrace('research', { eventId: saved.id });
      const updated = await researchEvent(saved, finders, deps.fetcher, deps.now(), undefined, { ...catalog, skipCanon: true }, { trace });
      try {
        await trace.finish(deps.store);
      } catch (err) {
        if (!(err instanceof BudgetExhausted)) throw err;
      }
      res.json({ event: await runReserved(() => saveEvent(updated, saved)) });
    } catch (err) {
      fail(res, err);
    }
  });

  // The weather on the event's days, when you ask. Returns { event, note }:
  // the event gains weather only when the archive had it.
  router.post('/events/:id/weather', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      const { weather, note } = await lookupWeather(event, deps.fetcher, deps.now());
      if (!weather) return res.json({ event, note });
      const updated = { ...event, weather, updatedAt: deps.now().toISOString() };
      res.json({ event: await saveEvent(updated, event) });
    } catch (err) {
      fail(res, err);
    }
  });

  // City suggestions as you type ("Las Vegas, NV").
  router.get('/places/cities', async (req, res) => {
    try {
      res.json({ cities: await citySuggestions(String(req.query.q ?? ''), deps.fetcher) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Where a city you stored is, for the map (?city=Las Vegas, NV&country=).
  router.get('/places/point', async (req, res) => {
    try {
      const city = String(req.query.city ?? '').slice(0, 200);
      const country = req.query.country ? String(req.query.country).slice(0, 100) : undefined;
      res.json({ point: await cityPoint(city, country, deps.fetcher) });
    } catch (err) {
      fail(res, err);
    }
  });

  // The state and country a stored city is in, offered for one tap
  // (?city=Las Vegas&region=&country=). Never saved here.
  router.get('/places/guess', async (req, res) => {
    try {
      const q = (k: string, max: number) => (req.query[k] ? String(req.query[k]).slice(0, max) : undefined);
      res.json(await placeGuess({ city: q('city', 200) ?? '', region: q('region', 100), country: q('country', 100) }, deps.fetcher));
    } catch (err) {
      fail(res, err);
    }
  });
}
