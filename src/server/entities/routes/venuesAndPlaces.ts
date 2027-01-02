import { Response, Router } from 'express';
import { logServerError } from '../../lineup/http';
import { currentMember } from '../../auth/requestScope';
import { venueLocation } from '../../canon/venueLocation';
import { suggestVenueNames } from '../../canon/venueSuggest';
import { applyVenueFill, inferVenuePlaces, planVenueFill } from '../../canon/venueFill';
import { applyVenueMerge, planVenueMerges, syncCanonicalVenueMerge, VenueMergeError } from '../../canon/venueMerge';
import { normalizeName } from '../../lineup/normalizeName';
import { EntityRouteContext } from './shared';

export function registerVenueAndPlaceRoutes(router: Router, ctx: EntityRouteContext): void {
  const { store, ownerOnly } = ctx;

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

  // Shows that name a venue but are not tied to its venue record. GET lists them; POST ties each one that matches an
  // existing venue (logged, undoable) and lists the rest. With create, the named shows get new venue records.
  router.get('/manage/canonical/venue-ties', ownerOnly, async (_req, res) => {
    try {
      const { untiedEditions } = await import('../editionHealth');
      res.json({ editions: await untiedEditions(store) });
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/venue-ties', ownerOnly, async (req, res) => {
    try {
      const { tieUntiedEditions } = await import('../editionHealth');
      const body = (req.body ?? {}) as { create?: unknown; ids?: unknown };
      const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string').slice(0, 50) : undefined;
      res.json(await tieUntiedEditions(store, { create: body.create === true, ...(ids ? { ids } : {}) }));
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
      const { planPlaceCleanup } = await import('../../canon/placeCleanup');
      res.json(await planPlaceCleanup(store));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/place-cleanup', ownerOnly, async (req, res) => {
    try {
      const { applyPlaceCleanup } = await import('../../canon/placeCleanup');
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
      const { applyPlaceMerge } = await import('../../canon/placeCleanup');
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
      const { isFormatKey } = await import('../../../shared/formats');
      const { regionCode } = await import('../../events/regions');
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
      const { planVenueFormatSeed } = await import('../../canon/venueFormatSeed');
      res.json(await planVenueFormatSeed(store));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/manage/canonical/venue-format-seed', ownerOnly, async (req, res) => {
    try {
      const { applyVenueFormatSeed } = await import('../../canon/venueFormatSeed');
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

  // Duplicate shared venues (venueMerge.ts): the groups, then a merge of one group per request. Each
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
}
