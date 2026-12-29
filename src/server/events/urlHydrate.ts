import type { Fetcher } from '../lineup/types';
import { currentBudget } from '../lineup/budget';
import { setlistfmById } from '../lineup/adapters/setlistfm';
import { cityLabel } from './place';
import { matchesTypedEvent } from './match';
import type { DetailCandidate, EventField } from './types';

const SETLISTFM_URL_RE =
  /^https?:\/\/(?:(?:www|m)\.)?setlist\.fm\/setlist\/[^/]+\/\d{4}\/[^/?#]+-([0-9a-f]{6,12})\.html(?:[?#]|$)/i;

const MAX_HYDRATIONS = 2;
const MIN_HYDRATE_BUDGET = 8;

export function extractSetlistFmId(url: string): string | null {
  const m = SETLISTFM_URL_RE.exec(url.trim());
  return m ? m[1].toLowerCase() : null;
}

function isoFromSetlistDate(ddmmyyyy?: string): string | undefined {
  const m = ddmmyyyy?.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : undefined;
}

export interface HydrateQuery {
  name: string;
  startDate?: string;
  artistName?: string;
  isAfterparty?: boolean;
}

export interface UrlHydrateStats {
  provider: 'setlistfm';
  attempted: number;
  hydrated: number;
  skippedBudget: number;
  attemptedUrls: Set<string>;
  ms: number;
}

/**
 * Hydrates Brave-discovered canonical `setlist.fm` URLs on date-bearing candidates
 * via `GET /rest/1.0/setlist/{id}` (1 API call, maxRetries: 0, remaining >= 8 per call).
 *
 * Rules:
 * - Never inspects raw undated Brave URLs (out of scope for v1).
 * - Deduplicates by extracted setlist ID and caps at MAX_HYDRATIONS (2) per run.
 * - Preserves `chooseOnly: true` whenever the source candidate was `chooseOnly` OR `!q.startDate` (`FalseAuto === 0`).
 * - Populates raw `performers[]` (never `stagedPerformers`) so artist key resolution reuses
 *   the single post-resolution batch in `details.ts`.
 * - Song lists (`sets`) are stripped inside `setlistfmById` per setlist.fm terms.
 */
export async function hydrateDiscoveredCandidates(
  candidates: DetailCandidate[],
  q: HydrateQuery,
  fetcher: Fetcher,
  maxCandidates = 5,
): Promise<UrlHydrateStats> {
  const t0 = Date.now();
  const attemptedUrls = new Set<string>();
  const stats: UrlHydrateStats = {
    provider: 'setlistfm',
    attempted: 0,
    hydrated: 0,
    skippedBudget: 0,
    attemptedUrls,
    ms: 0,
  };

  if (!process.env.SETLISTFM_API_KEY) return stats;

  const seenIds = new Set<string>();
  const slice = candidates.slice(0, maxCandidates);

  for (const c of slice) {
    if (stats.attempted >= MAX_HYDRATIONS) break;
    // Only hydrate candidates missing venue/city or backed solely by discovered snippets.
    const needsEnrichment = !c.venue || !c.city || c.sources.every((s) => s.sourceType === 'discovered');
    if (!needsEnrichment || !c.startDate) continue;

    // Find first canonical setlist.fm URL on this candidate not yet attempted.
    let targetUrl: string | undefined;
    let targetId: string | undefined;
    for (const s of c.sources) {
      if (s.sourceType !== 'discovered' || !s.sourceUrl) continue;
      const id = extractSetlistFmId(s.sourceUrl);
      if (!id || seenIds.has(id)) continue;
      targetUrl = s.sourceUrl;
      targetId = id;
      break;
    }
    if (!targetUrl || !targetId) continue;

    const b = currentBudget();
    const remaining = b ? b.limit - b.used : Number.POSITIVE_INFINITY;
    if (remaining < MIN_HYDRATE_BUDGET) {
      stats.skippedBudget += 1;
      break;
    }

    seenIds.add(targetId);
    attemptedUrls.add(targetUrl);
    stats.attempted += 1;

    try {
      const s = await setlistfmById(fetcher, targetId);
      if (!s) continue;
      const isoDate = isoFromSetlistDate(s.eventDate);
      if (!isoDate || isoDate !== c.startDate) continue;

      const country = s.venue?.city?.country?.name?.trim() || undefined;
      const rawCity = s.venue?.city?.name?.trim() || undefined;
      const rawRegion = s.venue?.city?.stateCode?.trim() || undefined;
      const formattedCity = cityLabel(rawCity, rawRegion, country);
      const venueName = s.venue?.name?.trim() || undefined;
      const artistName = s.artist?.name?.trim() || undefined;
      const tourName = s.tour?.name?.trim() || undefined;

      const names = [artistName, tourName].filter((v): v is string => Boolean(v));
      if (!matchesTypedEvent(q, { names, venue: venueName, city: formattedCity })) continue;

      const wasChooseOnly = Boolean(c.chooseOnly);
      const fields: EventField[] = ['startDate'];
      if (!c.name && artistName) c.name = artistName;
      if (!c.tourName && tourName) c.tourName = tourName;
      if (!c.venue && venueName) {
        c.venue = venueName;
        fields.push('venue');
      }
      if (!c.city && formattedCity) {
        c.city = formattedCity;
        fields.push('city');
      }
      if (!c.country && country) {
        c.country = country;
        fields.push('country');
      }
      // FalseAuto === 0 guardrail: preserve chooseOnly whenever source was chooseOnly OR query lacks explicit full startDate.
      if (wasChooseOnly || !q.startDate) {
        c.chooseOnly = true;
      }
      const canonicalUrl = s.url?.trim() || targetUrl;
      if (artistName) {
        const existingPerf = c.performers ?? [];
        if (!existingPerf.some((p) => p.name.toLowerCase() === artistName.toLowerCase())) {
          c.performers = [...existingPerf, { name: artistName, sourceType: 'setlistfm', sourceUrl: canonicalUrl }];
        }
      }
      c.sources.unshift({ sourceType: 'setlistfm', sourceUrl: canonicalUrl, fields });
      stats.hydrated += 1;
    } catch {
      // Opportunistic hydration failure never blocks research.
    }
  }

  stats.ms = Date.now() - t0;
  return stats;
}
