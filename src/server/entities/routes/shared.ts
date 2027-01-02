import { RequestHandler, Response } from 'express';
import { PipelineDeps } from '../../lineup/pipeline';
import { logServerError } from '../../lineup/http';
import { DetailFinder } from '../../events/details';
import { isLinking } from '../linkingStore';
import { EntityIntegrityError } from '../integrity';
import { ArtistChangeInput, isOwner } from '../canonicalManage';
import { CanonicalHistoryEntry, EditionOccurrenceConflictError, LineupStore } from '../../lineup/store/types';
import { currentMember } from '../../auth/requestScope';
import type { SeriesKind, SourceType } from '../../lineup/types';
import { ManageError } from '../manage';

export type ManageWrapper = (fn: (req: any) => Promise<unknown>) => (req: any, res: Response) => Promise<void>;

export interface EntityRouteContext {
  deps: PipelineDeps;
  store: LineupStore;
  finders: DetailFinder[];
  ownerOnly: RequestHandler;
  manage: ManageWrapper;
}

// listSeries caps at 5000 (supabaseStore and fileStore).
export const SERIES_LIST_MAX = 5000;

// Normalized names of series (name, brand, aliases), venues and organizations: a name remainder equal to one of
// these blocks a lineup match (docs/archive/edition-lineup-from-name-spec.md, Matching rule 4).
export const NAME_MATCH_EDITION_LIMIT = 5000;

// Canonical artist preview and apply. The body is one operation. Unknown ops, missing
// name/into and extra fields are refused with 400. The apply body also takes previewFingerprint.
const ARTIST_OPS = ['rename', 'alias-add', 'alias-remove', 'merge'] as const;
export const PREVIEW_STALE = 'Preview is out of date; review it again';

// Owner's Changes list: canonical operations only, newest first, 50 per page. The manifest and
// member details stay on the server; a row carries only what the list shows.
export const CHANGES_PAGE = 50;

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

export function changeRow(entry: CanonicalHistoryEntry) {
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

export function artistChangeBody(body: unknown, withFingerprint: boolean): { input: ArtistChangeInput; previewFingerprint?: string } {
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

export function parseSeriesString(v: unknown, field: string, max = 200): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') throw new ManageError(`${field} must be text.`, 400);
  const t = v.trim();
  if (t.length > max) throw new ManageError(`${field} is too long.`, 400);
  return t || undefined;
}

export function parseSeriesKind(v: unknown): SeriesKind {
  if (v === 'festival' || v === 'tour') return v;
  throw new ManageError('kind must be festival or tour.', 400);
}

export function parseSeriesAliases(v: unknown): string[] {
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

export function parseSeriesSourcePriority(v: unknown): SourceType[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !SERIES_SOURCES.has(x as SourceType))) {
    throw new ManageError('sourcePriority must be a list of valid source types.', 400);
  }
  return [...new Set(v as SourceType[])];
}

// Helper to return HTTP 409 with conflict details on edition occurrence collisions.
export function sendOccurrenceConflict(res: Response, err: unknown): boolean {
  if (err instanceof EditionOccurrenceConflictError || (err instanceof Error && err.name === 'EditionOccurrenceConflictError')) {
    const conflictingEdition = (err as EditionOccurrenceConflictError).conflictingEdition;
    res.status(409).json({ error: err.message, ...(conflictingEdition ? { conflictingEdition } : {}) });
    return true;
  }
  return false;
}

export function createEntityRouteContext(deps: PipelineDeps, finders: DetailFinder[]): EntityRouteContext {
  // Everything below needs the entity tables (migration 0014).
  const manage: ManageWrapper =
    (fn) =>
    async (req, res) => {
      try {
        if (!isLinking(deps.store)) {
          res.status(503).json({ error: 'Manage needs migration 0014 (the entity tables) in Supabase.' });
          return;
        }
        res.json(await fn(req));
      } catch (err) {
        if (err instanceof ManageError) {
          res.status(err.status).json({ error: err.message, conflict: err.conflict });
          return;
        }
        if (err instanceof EntityIntegrityError) {
          res.status(409).json({ error: err.message });
          return;
        }
        logServerError('entitiesRouter', err);
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    };

  // Owner-only canonical archive. Members get 403.
  const ownerOnly: RequestHandler = (_req, res, next) => {
    if (isOwner(currentMember())) {
      next();
      return;
    }
    res.status(403).json({ error: 'Only the owner can do this.' });
  };

  return { deps, store: deps.store, finders, ownerOnly, manage };
}
