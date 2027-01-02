import { Response, Router } from 'express';
import { getSupabaseClient } from '../../supabase';
import { createSupabaseBrandStore } from '../../brands/store';
import { logServerError, redactSecrets } from '../../lineup/http';
import {
  addArtistAka,
  appearancesFromRefs,
  isOwner,
  mergeArtists,
  planArtistChange,
  removeArtistAka,
  renameArtist,
  unifyArtists,
  withAkas,
} from '../canonicalManage';
import { MAX_CLEANUP_ROWS, type ArtistCleanupReport, type ArtistCleanupRow } from '../artistCleanupCsv';
import {
  artistIdsByKey,
  mergeCleanupRow,
  notSamePairsFor,
  runGuardedArtistCleanup,
  sameArtistRows,
  splitCleanupRow,
  xHalves,
  type SameArtistKind,
} from '../sameArtist';
import { CanonicalStoreError, computePortraitHealthCounts, isVerifiedStatus } from '../../lineup/store/types';
import { currentMember } from '../../auth/requestScope';
import type { ArtistPortrait } from '../../lineup/types';
import { normalizeName } from '../../lineup/normalizeName';
import { ManageError } from '../manage';
import { EntityRouteContext, PREVIEW_STALE, artistChangeBody } from './shared';

export function registerArtistAndCleanupRoutes(router: Router, ctx: EntityRouteContext): void {
  const { store, ownerOnly, manage } = ctx;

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

  // Detail view (owner only): one artist with the editions they appear in.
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

  // Multi-artist collaboration / group project aliases
  router.get('/collaborations', async (_req, res) => {
    try {
      const { listCollaborations, withProposals } = await import('../collaborations');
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
      const { saveCollaboration, groupProposalInput } = await import('../collaborations');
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
      const { saveCollaboration } = await import('../collaborations');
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
      const { removeCollaboration } = await import('../collaborations');
      res.json(await removeCollaboration(store, String(req.params.alias)));
    } catch (err) {
      logServerError('entitiesRouter', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
