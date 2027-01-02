import { Router } from 'express';
import { getSupabaseClient } from '../../supabase';
import { createSupabaseBrandStore } from '../../brands/store';
import { runSeriesCleanup } from '../seriesCleanup';
import { SERIES_CLEANUP_PLAN } from '../seriesCleanupPlan';
import { fixSeriesIssue, seriesHealth } from '../seriesHealth';
import { applyArtistBrandCleanup, previewArtistBrandCleanup } from '../artistBrandCleanup';
import { logServerError } from '../../lineup/http';
import { EntityIntegrityError } from '../integrity';
import {
  CANONICAL_EDITION_LIMIT,
  saveSeriesLogged,
  summarizeEdition,
  withBuiltSeriesName,
} from '../canonicalManage';
import { seriesSlugFor } from '../../lineup/text';
import type { SeriesKind, SeriesRecord } from '../../lineup/types';
import { normalizeName } from '../../lineup/normalizeName';
import { ManageError } from '../manage';
import {
  EntityRouteContext,
  SERIES_LIST_MAX,
  parseSeriesAliases,
  parseSeriesKind,
  parseSeriesSourcePriority,
  parseSeriesString,
} from './shared';

export function registerSeriesAndBrandRoutes(router: Router, ctx: EntityRouteContext): void {
  const { store, ownerOnly } = ctx;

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

  // Series health (docs/specs/series-sync.md, Rule 2): issues with one offer each, read-only; a fix is the owner's tap.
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
}
