import { Router } from 'express';
import { readActName } from '../lineup/actName';
import { logServerError, redactSecrets } from '../lineup/http';
import { normalizeName } from '../lineup/normalizeName';
import type { LineupStore } from '../lineup/store/types';
import type { ArtistPortrait } from '../lineup/types';

export const MAX_PORTRAIT_KEYS_QUERY = 50;

export interface ArtistPortraitView {
  artistKey: string;
  status: 'ready' | 'suppressed';
  url256?: string;
  url96?: string;
  // Large (640 px) variant; only when one exists and the owner has not marked it "keep small".
  urlLg?: string;
  source?: 'spotify' | 'manual';
}

export interface MemberPortraitsResponse {
  portraits: Record<string, ArtistPortraitView>;
  alterEgoOf: Record<string, string>;
  aliases: Record<string, string>;
}

const EMPTY_RESPONSE: MemberPortraitsResponse = {
  portraits: {},
  alterEgoOf: {},
  aliases: {},
};

export function toPublicView(row: ArtistPortrait): ArtistPortraitView | null {
  if (row.portraitStatus === 'ready' && row.portraitKey) {
    return {
      artistKey: row.artistKey,
      status: 'ready',
      url256: `/portraits/${row.portraitKey}`,
      ...(row.portraitKey96 ? { url96: `/portraits/${row.portraitKey96}` } : {}),
      ...(row.portraitKeyLg && !row.portraitKeepSmall ? { urlLg: `/portraits/${row.portraitKeyLg}` } : {}),
      ...(row.portraitSource === 'spotify' || row.portraitSource === 'manual'
        ? { source: row.portraitSource }
        : {}),
    };
  }
  if (row.portraitStatus === 'suppressed') {
    return {
      artistKey: row.artistKey,
      status: 'suppressed',
    };
  }
  return null;
}

function addNormalized(set: Set<string>, raw?: string | null): void {
  if (!raw) return;
  const key = normalizeName(raw);
  if (key) set.add(key);
}

// Authenticated member read API for artist portraits (docs/specs/artist-portraits.md §8.1).
// Never exposes internal errors, locks, retry state, or other members' data.
export function portraitMemberRouter(deps: { store: LineupStore }): Router {
  const router = Router();
  const { store } = deps;

  router.get('/portraits', async (req, res) => {
    try {
      const editionId = typeof req.query.editionId === 'string' ? req.query.editionId.trim() : '';
      const rawKeys = typeof req.query.keys === 'string' ? req.query.keys : '';

      const seedKeys = new Set<string>();

      if (editionId) {
        const edition = await store.getEdition(editionId);
        if (!edition) return res.json(EMPTY_RESPONSE);
        for (const p of edition.performances) {
          addNormalized(seedKeys, p.artistKey);
          addNormalized(seedKeys, p.name);
          if (p.alias) addNormalized(seedKeys, p.alias);
          for (const partner of p.b2b ?? []) addNormalized(seedKeys, partner);
        }
        for (const k of edition.artistKeys ?? []) addNormalized(seedKeys, k);
        for (const k of edition.seriesArtistKeys ?? []) addNormalized(seedKeys, k);
      } else if (rawKeys) {
        for (const part of rawKeys.split(',')) {
          const key = normalizeName(part);
          if (!key) continue;
          seedKeys.add(key);
          if (seedKeys.size >= MAX_PORTRAIT_KEYS_QUERY) break;
        }
      } else {
        // Member-scoped default: strictly the signed-in member's own logged events.
        const events = await store.listEvents();
        for (const ev of events) {
          for (const s of ev.seen) {
            addNormalized(seedKeys, s.key);
            addNormalized(seedKeys, s.name);
            if (s.alias) addNormalized(seedKeys, s.alias);
            for (const partner of s.b2b ?? []) addNormalized(seedKeys, partner);
          }
        }
      }

      if (seedKeys.size === 0) {
        return res.json(EMPTY_RESPONSE);
      }

      // 1-hop alias expansion (both solo aliases and collaboration aliases via readActName).
      const allAliases = await store.getAliases();
      const aliases: Record<string, string> = {};
      const expandedKeys = new Set<string>(seedKeys);

      for (const seed of seedKeys) {
        // If a seed name itself contains B2B syntax, include its constituent parts too.
        const seedParts = readActName(seed).parts;
        if (seedParts.length >= 2) {
          for (const part of seedParts) addNormalized(expandedKeys, part);
        }

        const target = allAliases[seed];
        if (!target) continue;
        aliases[seed] = target;
        addNormalized(expandedKeys, target);
        for (const part of readActName(target).parts) {
          addNormalized(expandedKeys, part);
        }
      }

      // 1-hop alter_ego_of expansion from canonical_artists (ignoring self-cycles).
      const artists = await store.getArtists([...expandedKeys]);
      const alterEgoOf: Record<string, string> = {};
      const portraitLookupKeys = new Set<string>(expandedKeys);

      for (const artist of artists) {
        if (!artist.alterEgoOf) continue;
        const parentKey = normalizeName(artist.alterEgoOf);
        if (!parentKey || parentKey === artist.key) continue;
        alterEgoOf[artist.key] = parentKey;
        portraitLookupKeys.add(parentKey);
      }

      const rows = await store.getArtistPortraits([...portraitLookupKeys]);
      const portraits: Record<string, ArtistPortraitView> = {};
      for (const row of rows) {
        const view = toPublicView(row);
        if (view) portraits[row.artistKey] = view;
      }

      return res.json({ portraits, alterEgoOf, aliases } satisfies MemberPortraitsResponse);
    } catch (err) {
      logServerError('portraitMemberRouter', err);
      res.status(500).json({ error: redactSecrets(err instanceof Error ? err.message : String(err)) });
    }
  });

  return router;
}
