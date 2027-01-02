import { Router } from 'express';
import { LoggedEvent } from '../types';
import { undoActivity } from '../undo';
import type { ActivityAction } from '../activityLog';
import { EventRouteContext } from './shared';

const VALID_ACTIONS = new Set(['create', 'update', 'delete', 'restore', 'undo']);

export function registerActivityAndExportRoutes(router: Router, ctx: EventRouteContext): void {
  const { deps, fail } = ctx;

  // Recently deleted shows, kept 90 days. Listed before /events/:id so "deleted" is not read as an id.
  router.get('/events/deleted', async (_req, res) => {
    try {
      res.json({ events: await deps.store.listDeletedEvents() });
    } catch (err) {
      fail(res, err);
    }
  });

  // Undo one Log row. 409 says why it was left alone, so the Log can tell you.
  // The body says whether the vault is unlocked; anything but `vaultLocked: false` counts as locked.
  router.post('/activity/:id/undo', async (req, res) => {
    try {
      const out = await undoActivity(deps.store, req.params.id, req.body?.vaultLocked !== false);
      if (out.ok) return res.status(204).end();
      res.status(out.reason === 'not-found' ? 404 : 409).json({ error: out.reason });
    } catch (err) {
      fail(res, err);
    }
  });

  // The Log: every save, delete and restore, paginated and filterable. Kept one year.
  router.get('/activity', async (req, res) => {
    try {
      const limit = Math.min(Math.max(Number(req.query.limit) || 25, 1), 200);
      const offset = Math.max(Number(req.query.offset) || 0, 0);
      const rawAction = typeof req.query.action === 'string' ? req.query.action : '';
      const action = VALID_ACTIONS.has(rawAction) ? (rawAction as ActivityAction) : undefined;
      const eventId = typeof req.query.eventId === 'string' && req.query.eventId.trim() ? req.query.eventId.trim() : undefined;
      const sort = req.query.sort === 'asc' ? 'asc' : 'desc';
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      let eventIds: string[] | undefined;
      if (q) {
        const needle = q.toLowerCase();
        const [active, deleted] = await Promise.all([deps.store.listEvents(), deps.store.listDeletedEvents()]);
        eventIds = [...active, ...deleted]
          .filter((e) => e.name.toLowerCase().includes(needle))
          .map((e) => e.id);
      }
      const page = await deps.store.listActivityPage({
        limit,
        offset,
        action,
        eventId,
        eventIds,
        fieldQuery: q || undefined,
        sort,
      });
      res.json(page);
    } catch (err) {
      fail(res, err);
    }
  });

  // Delete permanently: only a show already in Recently deleted can be erased.
  router.post('/events/:id/erase', async (req, res) => {
    try {
      const erased = await deps.store.eraseDeletedEvent(req.params.id);
      if (!erased) return res.status(404).json({ error: 'Not in Recently deleted.' });
      res.status(204).end();
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/events/trash/empty', async (_req, res) => {
    try {
      res.json({ removed: await deps.store.emptyTrash() });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/events/:id/restore', async (req, res) => {
    try {
      const restored = await deps.store.restoreEvent(req.params.id);
      if (!restored) return res.status(404).json({ error: 'Not in Recently deleted.' });
      res.status(204).end();
    } catch (err) {
      fail(res, err);
    }
  });

  // Lightweight poll for active lookups and pending research across events.
  router.get('/events/poll', async (req, res) => {
    try {
      const rawIds = typeof req.query.ids === 'string' ? req.query.ids : '';
      const ids = rawIds.split(',').map((s) => s.trim()).filter(Boolean);
      if (ids.length === 0) {
        return res.json({ jobs: [], pendingIds: [] });
      }
      const eventLookups = await Promise.all(ids.map((id) => deps.store.getEvent(id)));
      const events = eventLookups.filter((e): e is LoggedEvent => Boolean(e));
      const pendingIds = events.filter((e) => e.details?.status === 'pending').map((e) => e.id);
      const jobIdsFromEvents = events.map((e) => e.lineupJobId).filter((id): id is string => Boolean(id));
      const missedIds = ids.filter((_, idx) => !eventLookups[idx]);
      const allJobIds = [...new Set([...jobIdsFromEvents, ...missedIds])];
      const jobs = allJobIds.length
        ? deps.store.getJobSummaries
          ? await deps.store.getJobSummaries(allJobIds)
          : await deps.store.getJobs(allJobIds)
        : [];
      for (const e of events) {
        if (e.lineupJobId) {
          const j = jobs.find((job) => job.id === e.lineupJobId);
          if (j && !j.eventId) j.eventId = e.id;
        }
      }
      res.json({ jobs, pendingIds });
    } catch (err) {
      fail(res, err);
    }
  });
}
