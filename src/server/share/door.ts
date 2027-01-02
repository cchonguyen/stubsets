import type { LineupStore } from '../lineup/store/types';
import { redactSecrets } from '../lineup/http';
import { type AccessConfig, verifyAccessToken } from './access';
import { findShareLink } from './links';
import { NOT_ACTIVE_HTML, renderSharePage, SHARE_HEADERS, UNAVAILABLE_HTML } from './page';
import type { ShareSettings, ShareView } from './types';
import { normalizeName } from '../lineup/normalizeName';
import type { PortraitStorage } from '../portraits/storage';
import { loadVenueFormats } from '../events/inherit';
import { buildShareView, isOver, todayIn } from './view';
import { renderShareArtistsPage, type ShareArtistPosterTile } from './artistsPage';
import { artistSummaries, sortArtists } from '../../services/artists';
import { pressById } from '../../shared/posterPresses';
import { genresByArtist, topStyles, umbrellaNames, type ArtistGenres } from '../../services/genres';
import { genreKey } from '../events/genreVocabulary';
import {
  artistGenreLabel,
  artistPosterCount,
  matchesArtistGenre,
  parseArtistPosterPress,
  parseArtistPosterTheme,
  parseArtistSort,
  posterArtistHue,
  posterArtistInitials,
} from '../../services/artistPoster';
import { isPublicPath, oldAppLink, robotsTxt, SITE_ORIGIN, sitemapXml } from '../site/publicPaths';
import type { EmailPreferenceStore } from '../email/store';
import { handleUnsubscribeRequest, unsubscribeSecretFromEnv } from '../email/unsubscribe';

// The page for these settings, read with the share columns only. Used by
// /s/<code> and by the owner's preview.
export async function sharePageHtml(store: LineupStore, settings: ShareSettings, now: Date, code?: string): Promise<string> {
  const events = await store.listShareEvents();
  const editionIds = [...new Set(events.flatMap((e) => (e.editionId ? [e.editionId] : [])))];
  const lineups = editionIds.length ? await store.editionLineupFacts(editionIds) : {};
  // The shared Format lives on the edition (falling back to its venue's default Format/Setting); shown only when Format is on.
  let shown = events;
  if (settings.showFormat && editionIds.length) {
    const headers = await store.getEditionHeaders(editionIds);
    const venueFormats = await loadVenueFormats(store, headers);
    const byEd = new Map(
      headers.map((h) => {
        const vf = h.venueId ? venueFormats.get(h.venueId) : undefined;
        return [h.id, { editionFormat: h.format ?? vf?.defaultFormat, venueSetting: vf?.setting }];
      }),
    );
    shown = events.map((e) => {
      const info = e.editionId ? byEd.get(e.editionId) : undefined;
      if (!info || (!info.editionFormat && !info.venueSetting)) return e;
      return {
        ...e,
        ...(info.editionFormat ? { editionFormat: info.editionFormat } : {}),
        ...(info.venueSetting ? { venueSetting: info.venueSetting } : {}),
      };
    });
  }
  const view = buildShareView(shown, settings, now, lineups);
  // The preview image's address carries the link's code, so it opens only for people who have the link.
  const cardUrl = code && settings.previewPhotos && settings.previewImage ? `${SITE_ORIGIN}/s/${code}/card.png` : undefined;
  return renderSharePage(await withCollagePhotos(store, view), { cardUrl });
}

// The six most-seen acts get their large shared portrait for the page's collage (docs/specs/artist-photo-showcase.md §6).
// Only names the page already lists are looked up; a lookup failure leaves the page as it was.
export async function withCollagePhotos(store: LineupStore, view: ShareView): Promise<ShareView> {
  const top = view.mostSeen.slice(0, 6);
  const keys = [...new Set(top.map((r) => normalizeName(r.name)).filter(Boolean))];
  if (!keys.length) return view;
  try {
    const rows = await store.getArtistPortraits(keys);
    const lg = new Map(
      rows.flatMap((r) => (r.portraitStatus === 'ready' && r.portraitKeyLg && !r.portraitKeepSmall ? [[r.artistKey, `/portraits/${r.portraitKeyLg}`] as const] : [])),
    );
    if (!lg.size) return view;
    return {
      ...view,
      mostSeen: view.mostSeen.map((r, i) => {
        const photo = i < 6 ? lg.get(normalizeName(r.name)) : undefined;
        return photo ? { ...r, photo } : r;
      }),
    };
  } catch (err) {
    console.warn('shareDoor: portrait enrichment failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
    return view;
  }
}

// Cloudflare Access keeps its sign-in token in this cookie as well as in the
// header it adds to requests it lets through. On a public page the header is
// missing, so the cookie is how the Worker knows who is signed in.
export async function isSignedIn(request: Request, access: AccessConfig | null, verify: typeof verifyAccessToken = verifyAccessToken): Promise<boolean> {
  if (!access) return false;
  const cookies = request.headers.get('cookie') ?? '';
  const token = cookies
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith('CF_Authorization='))
    ?.slice('CF_Authorization='.length);
  if (!token) return false;
  return verify(decodeURIComponent(token), access);
}

// The first thing the Worker runs on every request it sees. Share page
// paths are answered here and never reach Express or the static files; old
// app addresses are sent on to /app; every other request that is not a public
// page (publicPaths.ts) needs a valid Cloudflare Access token when that check
// is configured. Returns the response to send, or null to carry on.

// Exactly /s/ and a 22-character code. Anything else under /s (any case, a
// trailing slash, more path, percent-encoding) is the "not active" page.
const SHARE_PATH = /^\/s\/([A-Za-z0-9_-]{22})$/;
const UNDER_SHARE = /^\/s(\/|$)/i;
// The link preview image: /s/<code>/card.png, while the owner has the option on.
const CARD_PATH = /^\/s\/([A-Za-z0-9_-]{22})\/card\.png$/;
// The read-only shareable Artists poster view: /s/<code>/artists?...
const ARTISTS_PATH = /^\/s\/([A-Za-z0-9_-]{22})\/artists$/;

async function shareArtistsHtml(store: LineupStore, settings: ShareSettings, now: Date, code: string, searchParams: URLSearchParams): Promise<string> {
  const today = todayIn(settings.timeZone, now);
  const events = (await store.listShareEvents()).filter((e) => isOver(e, today));
  const theme = parseArtistPosterTheme(searchParams.get('theme'));
  const press = pressById(parseArtistPosterPress(searchParams.get('press')));
  const sort = parseArtistSort(searchParams.get('sort'));
  const genreParam = searchParams.get('genre')?.trim() ?? '';
  const searchQuery = searchParams.get('q')?.trim() ?? '';
  const q = searchQuery.toLowerCase();

  // Seen-only artists (no surprise guests, matching buildShareView).
  const allArtists = artistSummaries(events);
  let filtered = allArtists.filter((a) => !q || a.name.toLowerCase().includes(q));
  let genreMap = new Map<string, ArtistGenres>();
  let genreLabelText = '';

  if (genreParam && filtered.length) {
    const keys = filtered.map((a) => a.key);
    const [rawGenres, vocab] = await Promise.all([
      store.listArtistGenresByKeys ? store.listArtistGenresByKeys(keys) : Promise.resolve([]),
      store.getGenreVocabulary(),
    ]);
    genreMap = genresByArtist(rawGenres, vocab);
    const umbrellas = [...umbrellaNames(vocab)];
    const styleMap = new Map<string, string>();
    for (const a of allArtists) {
      for (const x of genreMap.get(a.key)?.genres ?? []) {
        const k = genreKey(x.style);
        if (k && !styleMap.has(k)) styleMap.set(k, x.style);
      }
    }
    genreLabelText = artistGenreLabel(genreParam, umbrellas, [...styleMap.entries()]);
    filtered = filtered.filter((a) => matchesArtistGenre(genreMap.get(a.key), genreParam, vocab));
  }

  const ordered = sortArtists(filtered, sort);
  const shown = ordered.slice(0, artistPosterCount(theme, ordered.length));
  const shownKeys = shown.map((a) => a.key);
  let portraitByKey = new Map<string, { url?: string; urlLg?: string }>();
  if (shownKeys.length) {
    try {
      const rows = await store.getArtistPortraits(shownKeys);
      portraitByKey = new Map(
        rows
          .filter((r) => r.portraitStatus === 'ready')
          .map((r) => [
            r.artistKey,
            {
              url: r.portraitKey ? `/portraits/${r.portraitKey}` : undefined,
              urlLg: r.portraitKeyLg && !r.portraitKeepSmall ? `/portraits/${r.portraitKeyLg}` : undefined,
            },
          ]),
      );
    } catch {
      // Portrait lookup failure falls back cleanly to monograms.
    }
  }

  const first = Math.min(...ordered.flatMap((a) => (a.firstYear ? [a.firstYear] : [])));
  const last = Math.max(...ordered.flatMap((a) => (a.lastYear ? [a.lastYear] : [])));
  const yearSpan = Number.isFinite(first) && Number.isFinite(last) ? (first === last ? String(first) : `${first}–${last}`) : undefined;

  const tiles: ShareArtistPosterTile[] = shown.map((a, i) => {
    const p = portraitByKey.get(a.key);
    const isBig =
      (theme === 'swiss' && i < 2) ||
      (theme === 'zine' && i < 2) ||
      (theme === 'riso' && i < 2) ||
      ((theme === 'editorial' || theme === 'club') && i < 3);
    const subtitle =
      sort === 'recent' && a.lastYear
        ? `LAST ${a.lastYear}`
        : sort === 'first' && a.firstYear
          ? `FIRST ${a.firstYear}`
          : a.firstYear && a.lastYear
            ? a.firstYear === a.lastYear
              ? String(a.firstYear)
              : `${a.firstYear}–${a.lastYear}`
            : undefined;
    const g = genreMap.get(a.key);
    return {
      rank: i + 1,
      name: a.name,
      times: a.events.length,
      subtitle,
      genre: g?.genres.length ? topStyles(g, 1)[0] : undefined,
      photo: p?.urlLg ?? (isBig ? undefined : p?.url),
      initials: posterArtistInitials(a.name),
      hue: posterArtistHue(a.key),
    };
  });

  return renderShareArtistsPage({
    displayName: settings.displayName,
    backHref: `/s/${code}`,
    theme,
    press,
    sort,
    genreLabel: genreLabelText || undefined,
    searchQuery: searchQuery || undefined,
    totalMatching: ordered.length,
    yearSpan,
    tiles,
  });
}

export interface DoorDeps {
  store: () => Promise<LineupStore>;
  access: AccessConfig | null;
  now?: () => Date;
  verify?: typeof verifyAccessToken;
  emailPrefs?: () => Promise<EmailPreferenceStore | null>;
  unsubscribeSecret?: string | null;
  /** Where share-link preview cards are stored (the portrait bucket); none means no card is served. */
  shareCards?: () => PortraitStorage | null;
}

const html = (body: string, status: number, method: string) =>
  new Response(method === 'HEAD' ? null : body, { status, headers: SHARE_HEADERS });

export async function frontDoor(request: Request, deps: DoorDeps): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const moved = oldAppLink(url);
  if (moved) return new Response(null, { status: 302, headers: { Location: moved, 'Cache-Control': 'no-store' } });
  // A signed-in visitor goes straight to the app from the marketing page, unless
  // they asked for the public page with ?public=1.
  if (path === '/' && url.searchParams.get('public') !== '1' && (await isSignedIn(request, deps.access, deps.verify))) {
    return new Response(null, { status: 302, headers: { Location: '/app', 'Cache-Control': 'private, no-store', Vary: 'Cookie' } });
  }
  if (path === '/robots.txt') return new Response(robotsTxt(SITE_ORIGIN), { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
  if (path === '/sitemap.xml') return new Response(sitemapXml(SITE_ORIGIN), { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
  if (path === '/unsubscribe') {
    return handleUnsubscribeRequest(request, {
      prefs: deps.emailPrefs ?? (async () => null),
      secret: deps.unsubscribeSecret !== undefined ? deps.unsubscribeSecret : unsubscribeSecretFromEnv(),
      now: deps.now,
    });
  }
  const cardCode = request.method === 'GET' || request.method === 'HEAD' ? CARD_PATH.exec(path)?.[1] : undefined;
  if (cardCode) return shareCardResponse(cardCode, request.method === 'HEAD', deps);
  if (UNDER_SHARE.test(path)) {
    const method = request.method === 'HEAD' ? 'HEAD' : 'GET';
    const isRead = request.method === 'GET' || request.method === 'HEAD';
    const artistsCode = isRead ? ARTISTS_PATH.exec(path)?.[1] : undefined;
    if (artistsCode) {
      try {
        const store = await deps.store();
        const link = await findShareLink(store, artistsCode);
        if (!link) return html(NOT_ACTIVE_HTML, 404, method);
        const owner = link.userId && store.forUser ? store.forUser({ userId: link.userId, role: 'member' }) : store;
        const page = await shareArtistsHtml(owner, link.settings, deps.now?.() ?? new Date(), artistsCode, url.searchParams);
        console.log(`Share artists poster served for link ${link.id}`);
        return html(page, 200, method);
      } catch (err) {
        console.error('Share artists poster failed:', err instanceof Error ? err.message : String(err));
        return html(UNAVAILABLE_HTML, 503, method);
      }
    }
    const code = isRead ? SHARE_PATH.exec(path)?.[1] : undefined;
    if (!code) return html(NOT_ACTIVE_HTML, 404, method);
    try {
      const store = await deps.store();
      const link = await findShareLink(store, code);
      if (!link) return html(NOT_ACTIVE_HTML, 404, method);
      // A member's link shows that member's events only (multi-user mode).
      const owner = link.userId && store.forUser ? store.forUser({ userId: link.userId, role: 'member' }) : store;
      const page = await sharePageHtml(owner, link.settings, deps.now?.() ?? new Date(), code);
      // Only the link's id is logged, never its code.
      console.log(`Share page served for link ${link.id}`);
      return html(page, 200, method);
    } catch (err) {
      console.error('Share page failed:', err instanceof Error ? err.message : String(err));
      return html(UNAVAILABLE_HTML, 503, method);
    }
  }
  if (deps.access && !isPublicPath(path)) {
    const ok = await (deps.verify ?? verifyAccessToken)(request.headers.get('cf-access-jwt-assertion'), deps.access);
    if (!ok) return new Response('Sign in required.', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  return null;
}

const NO_CARD = () => new Response('Not found.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

// The stored preview card for an active link with the option on; anything else is a plain 404.
async function shareCardResponse(code: string, head: boolean, deps: DoorDeps): Promise<Response> {
  try {
    const storage = deps.shareCards?.() ?? null;
    if (!storage) return NO_CARD();
    const link = await findShareLink(await deps.store(), code);
    const key = link?.settings.previewPhotos ? link.settings.previewImage : undefined;
    if (!key) return NO_CARD();
    const obj = await storage.get(key);
    if (!obj) return NO_CARD();
    return new Response(head ? null : (obj.bytes as unknown as BodyInit), {
      status: 200,
      headers: {
        'Content-Type': obj.contentType,
        'Cache-Control': 'public, max-age=600',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex',
      },
    });
  } catch (err) {
    console.error('Share card failed:', err instanceof Error ? err.message : String(err));
    return NO_CARD();
  }
}
