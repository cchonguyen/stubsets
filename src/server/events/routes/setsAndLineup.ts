import { Router } from 'express';
import { InputError } from '../../lineup/pipeline';
import { MusicBrainzUnavailableError } from '../../lineup/musicbrainz';
import { clashfinderChoices, startBulkLookups, startLineupLookup } from '../service';
import { nameArtistSuggestions, MAX_BULK_SUGGESTIONS, storedNameSuggestions } from '../artists';
import { currentMember } from '../../auth/requestScope';
import { EventRouteContext } from './shared';

export function registerSetsAndLineupRoutes(router: Router, ctx: EventRouteContext): void {
  const { deps, runner, fail, load } = ctx;

  // Parts of the event's name that MusicBrainz knows as artists, offered as
  // one tap. Separate from GET /events/:id because it waits on MusicBrainz.
  router.get('/events/:id/name-artists', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      res.json({ suggestions: await nameArtistSuggestions(event, deps.fetcher) });
    } catch (err) {
      if (err instanceof MusicBrainzUnavailableError) {
        return res.status(200).json({ suggestions: [], unavailable: true });
      }
      fail(res, err);
    }
  });

  // Name suggestions for many events ({ ids }), from stored data only.
  router.post('/events/name-artists', async (req, res) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
      if (ids.length > MAX_BULK_SUGGESTIONS) throw new InputError(`At most ${MAX_BULK_SUGGESTIONS} events at a time.`);
      res.json({ suggestions: await storedNameSuggestions(deps.store, ids) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Stage 2 for several events at once ({ ids }), from the Table. Queued only;
  // the worker (or the Cloudflare cron) drains them one at a time.
  router.post('/events/lineups', async (req, res) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
      res.status(201).json(await startBulkLookups(deps, ids));
    } catch (err) {
      fail(res, err);
    }
  });

  // Stage 2: find who played. Optional { lineupUrl } points at a known page.
  router.post('/events/:id/lineup', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      const result = await startLineupLookup(deps, event, req.body?.lineupUrl, { replaceConfirmed: req.body?.replaceConfirmed === true });
      if (result.job.status === 'queued') await runner.kick(result.job.id);
      res.status(201).json(result);
    } catch (err) {
      fail(res, err);
    }
  });

  // Stage 2 from a set-times page the owner pasted: { url, text }. The link is never requested; the lookup runs only
  // the pasted source (docs/specs/pasted-set-times.md). Owner only until Charlie widens it.
  router.post('/events/:id/lineup/paste', async (req, res) => {
    try {
      const member = currentMember();
      if (member && member.role !== 'owner') return res.status(403).json({ error: 'Only the owner can paste set times for now.' });
      const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      if (!/^https?:\/\/\S+$/i.test(url)) throw new InputError('Add the link of the page you copied the set times from.');
      if (!text.trim()) throw new InputError('Paste the set times text.');
      const event = await load(req.params.id, res);
      if (!event) return;
      const result = await startLineupLookup(deps, event, undefined, { pasted: { url, text } });
      if (result.job.status === 'queued') await runner.kick(result.job.id);
      res.status(201).json(result);
    } catch (err) {
      fail(res, err);
    }
  });

  // Stage 2: every Clashfinder version that matches, for the "Not this version?" pick.
  router.get('/events/:id/lineup/versions', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      res.json({ versions: await clashfinderChoices(deps, event) });
    } catch (err) {
      fail(res, err);
    }
  });
}
