import type { LoggedEvent } from '../server/events/types';
import type {
  ArtistGenres,
  GenreRelationOrigin,
  GenreShare,
  GenreVocabulary,
  VocabGenre,
} from '../server/events/genreTypes';
import { genreKey, levelOf, NOT_GROUPED } from '../server/events/genreVocabulary';
import { countedSets } from './genres';

export const CONSTELLATION_VIEW_W = 1280;
export const CONSTELLATION_VIEW_H = 760;
export const BRIDGE_MIN_WEIGHT = 0.13;
export const INTRA_MIN_WEIGHT = 0.13;
export const INTRA_FALLBACK_MIN_WEIGHT = 0.08;
export const UNSEEN_BRIDGE_MIN_WEIGHT = 0.25;
export const MAX_UNSEEN_BRIDGES = 20;

export type ConstellationLimit = 40 | 60 | 'all';
export type ConstellationTheme = 'dark' | 'light';

export interface ConstellationArtistEvent {
  id: string;
  name: string;
  date: string;
}

export interface ConstellationArtist {
  key: string;
  name: string;
  sets: number;
  weightedSets: number;
  events: ConstellationArtistEvent[];
}

export interface ConstellationNode {
  key: string;
  name: string;
  familyKey: string;
  familyName: string;
  macroKey: string;
  macroName: string;
  ungrouped: boolean;
  artistCount: number;
  sets: number;
  seen: boolean;
  unseenBridge: boolean;
  artists: ConstellationArtist[];
  x: number;
  y: number;
  r: number;
  labelX: number;
  labelY: number;
  labelAnchor: 'middle' | 'start' | 'end';
  prominent: boolean;
  color: string;
}

export interface ConstellationEdge {
  id: string;
  source: string;
  target: string;
  weight: number;
  kind: 'intra' | 'bridge';
  origin: GenreRelationOrigin;
  color: string;
}

export interface ConstellationNeighbor {
  key: string;
  weight: number;
  kind: 'intra' | 'bridge';
}

export interface ConstellationFamily {
  key: string;
  name: string;
  macroName: string;
  ungrouped: boolean;
  color: string;
  genreCount: number;
  artistCount: number;
}

export interface ConstellationModel {
  nodes: ConstellationNode[];
  nodeByKey: Map<string, ConstellationNode>;
  edges: ConstellationEdge[];
  neighborsByKey: Map<string, ConstellationNeighbor[]>;
  families: ConstellationFamily[];
  totalSeenGenres: number;
  totalSeenArtists: number;
  shownSeenGenres: number;
  availableUnseenCount: number;
  maxArtistCount: number;
}

export interface BuildConstellationOptions {
  limit?: ConstellationLimit;
  includeUnseenBridges?: boolean;
  theme?: ConstellationTheme;
}

export interface ConstellationSearchMatch {
  matchedGenreKeys: Set<string>;
  matchedArtistName: string | null;
}

const UNGROUPED_SLUG = 'not-grouped';

const FAMILY_COLORS: Record<string, { dark: string; light: string }> = {
  house: { dark: '#29b6f6', light: '#0284c7' },
  bassdubstep: { dark: '#9c5cff', light: '#7c3aed' },
  techno: { dark: '#f03e5e', light: '#dc2626' },
  trance: { dark: '#18c79e', light: '#0d9488' },
  ukgbreaksdnb: { dark: '#f59e0b', light: '#d97706' },
  mainstreamdancepop: { dark: '#ec4899', light: '#db2777' },
  indiealtrock: { dark: '#22c55e', light: '#16a34a' },
  harddancerave: { dark: '#f07185', light: '#e11d48' },
  indiealtpop: { dark: '#f472b6', light: '#c026d3' },
  trapmainstreamrap: { dark: '#f97316', light: '#ea580c' },
  indiedowntempoelectronic: { dark: '#7c7ff2', light: '#4f46e5' },
  contemporaryaltrb: { dark: '#e5a912', light: '#b45309' },
  punkemohardcore: { dark: '#16c762', light: '#15803d' },
  altundergroundhiphop: { dark: '#eb8334', light: '#c2410c' },
  soulneosoulfunk: { dark: '#facc15', light: '#a16207' },
  eastasianpop: { dark: '#a78bfa', light: '#6d28d9' },
  hyperpopclubpop: { dark: '#d96bff', light: '#9333ea' },
  classicregionalrap: { dark: '#fb923c', light: '#c2410c' },
  classicpsychrock: { dark: '#4ade80', light: '#15803d' },
  metalheavy: { dark: '#f87171', light: '#b91c1c' },
  afrobeatscaribbean: { dark: '#2dd4bf', light: '#0f766e' },
  latinreggaeton: { dark: '#fb7185', light: '#be123c' },
  worldregional: { dark: '#38bdf8', light: '#0369a1' },
  countryamericana: { dark: '#d97706', light: '#92400e' },
  folksingersongwriter: { dark: '#84cc16', light: '#4d7c0f' },
  jazzblues: { dark: '#60a5fa', light: '#1d4ed8' },
  classicalorchestral: { dark: '#c084fc', light: '#7e22ce' },
  soundtrackscore: { dark: '#94a3b8', light: '#475569' },
};

const FALLBACK_COLORS: Record<ConstellationTheme, readonly string[]> = {
  dark: [
    '#38bdf8',
    '#34d399',
    '#fbbf24',
    '#f472b6',
    '#a78bfa',
    '#fb923c',
    '#2dd4bf',
    '#f87171',
    '#60a5fa',
    '#4ade80',
    '#e879f9',
    '#facc15',
  ],
  light: [
    '#0284c7',
    '#059669',
    '#b45309',
    '#be185d',
    '#6d28d9',
    '#c2410c',
    '#0f766e',
    '#b91c1c',
    '#1d4ed8',
    '#15803d',
    '#a21caf',
    '#a16207',
  ],
};

const SEED_FAMILY_ORDER = [
  'house',
  'techno',
  'trance',
  'ukgbreaksdnb',
  'harddancerave',
  'bassdubstep',
  'indiedowntempoelectronic',
  'hyperpopclubpop',
  'eastasianpop',
  'mainstreamdancepop',
  'trapmainstreamrap',
  'altundergroundhiphop',
  'soulneosoulfunk',
  'contemporaryaltrb',
  'indiealtpop',
  'indiealtrock',
  'punkemohardcore',
];

export function familyColor(familyName: string, theme: ConstellationTheme = 'dark'): string {
  const k = genreKey(familyName);
  if (!k || k === 'notgrouped') return theme === 'dark' ? '#94a3b8' : '#64748b';
  const mapped = FAMILY_COLORS[k];
  if (mapped) return mapped[theme];
  let hash = 2166136261;
  for (let i = 0; i < k.length; i++) {
    hash ^= k.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const palette = FALLBACK_COLORS[theme];
  return palette[Math.abs(hash) % palette.length];
}

export function bridgeEdgeColor(theme: ConstellationTheme = 'dark'): string {
  return theme === 'dark' ? '#d4a843' : '#b47b09';
}

const usableShares = (row?: ArtistGenres): GenreShare[] =>
  (row?.genres ?? []).filter((x) => genreKey(x.style) && x.weight > 0);

function dateOfEvent(e: Pick<LoggedEvent, 'startDate' | 'year' | 'month'>): string {
  if (e.startDate) return e.startDate;
  if (e.year) return `${e.year}-${String(e.month ?? 1).padStart(2, '0')}`;
  return '';
}

interface RawGenreAccum {
  key: string;
  sets: number;
  artists: Map<
    string,
    {
      key: string;
      name: string;
      sets: number;
      weightedSets: number;
      events: Map<string, ConstellationArtistEvent>;
    }
  >;
}

interface ShareInfo {
  name: string;
  family?: string;
  macro?: string;
}

interface UndirectedAdj {
  a: string;
  b: string;
  weight: number;
  origin: GenreRelationOrigin;
}

interface LabelBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function overlapArea(r1: LabelBox, r2: LabelBox): number {
  const ox = Math.max(0, Math.min(r1.x2, r2.x2) - Math.max(r1.x1, r2.x1));
  const oy = Math.max(0, Math.min(r1.y2, r2.y2) - Math.max(r1.y1, r2.y1));
  return ox * oy;
}

function sortEventsNewestFirst(events: ConstellationArtistEvent[]): ConstellationArtistEvent[] {
  return [...events].sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
}

function resolveTaxonomy(
  key: string,
  vocabByKey: Map<string, VocabGenre>,
  shareInfoByKey: Map<string, ShareInfo>,
): {
  name: string;
  familyKey: string;
  familyName: string;
  macroKey: string;
  macroName: string;
  ungrouped: boolean;
} {
  const vocabRow = vocabByKey.get(key);
  const shareInfo = shareInfoByKey.get(key);
  const name = vocabRow?.name ?? shareInfo?.name ?? key;

  let fam: { key: string; name: string } | undefined;
  const famRow = vocabRow?.primaryParent ? vocabByKey.get(vocabRow.primaryParent) : undefined;
  if (famRow && levelOf(famRow) === 'family') {
    fam = { key: famRow.key, name: famRow.name };
  } else if (shareInfo?.family) {
    fam = { key: `family:${genreKey(shareInfo.family)}`, name: shareInfo.family };
  }

  if (!fam) {
    return {
      name,
      familyKey: `family:${UNGROUPED_SLUG}`,
      familyName: NOT_GROUPED,
      macroKey: `macro:${UNGROUPED_SLUG}`,
      macroName: NOT_GROUPED,
      ungrouped: true,
    };
  }

  const famVocab = vocabByKey.get(fam.key);
  const macRow = famVocab?.primaryParent ? vocabByKey.get(famVocab.primaryParent) : undefined;
  if (macRow && levelOf(macRow) === 'macro') {
    return {
      name,
      familyKey: fam.key,
      familyName: fam.name,
      macroKey: macRow.key,
      macroName: macRow.name,
      ungrouped: false,
    };
  }
  if (shareInfo?.macro) {
    return {
      name,
      familyKey: fam.key,
      familyName: fam.name,
      macroKey: `macro:${genreKey(shareInfo.macro)}`,
      macroName: shareInfo.macro,
      ungrouped: false,
    };
  }
  return {
    name,
    familyKey: fam.key,
    familyName: fam.name,
    macroKey: `macro:${UNGROUPED_SLUG}`,
    macroName: NOT_GROUPED,
    ungrouped: false,
  };
}

export function buildGenreConstellation(
  events: LoggedEvent[],
  byArtist: Map<string, ArtistGenres>,
  vocabulary: GenreVocabulary | undefined,
  options: BuildConstellationOptions = {},
): ConstellationModel {
  const limit: ConstellationLimit = options.limit ?? 60;
  const includeUnseenBridges = options.includeUnseenBridges ?? false;
  const theme: ConstellationTheme = options.theme ?? 'dark';

  const vocabGenres = vocabulary?.genres ?? [];
  const vocabByKey = new Map<string, VocabGenre>();
  for (const g of vocabGenres) vocabByKey.set(g.key, g);

  const shareInfoByKey = new Map<string, ShareInfo>();
  for (const row of byArtist.values()) {
    for (const share of usableShares(row)) {
      const k = genreKey(share.style);
      if (!shareInfoByKey.has(k)) {
        shareInfoByKey.set(k, { name: share.style, family: share.family, macro: share.macro });
      }
    }
  }

  const globalSeenArtists = new Set<string>();
  const accumByGenre = new Map<string, RawGenreAccum>();

  for (const e of events) {
    if (e.attendance === 'planned' || e.attendance === 'missed') continue;
    const evDate = dateOfEvent(e);
    for (const s of countedSets(e, byArtist)) {
      const genres = usableShares(byArtist.get(s.key));
      if (!genres.length) continue;
      globalSeenArtists.add(s.key);
      const totalWeight = genres.reduce((sum, x) => sum + x.weight, 0);
      if (totalWeight <= 0) continue;

      for (const share of genres) {
        const k = genreKey(share.style);
        const w = (s.sets * share.weight) / totalWeight;
        let accum = accumByGenre.get(k);
        if (!accum) {
          accum = { key: k, sets: 0, artists: new Map() };
          accumByGenre.set(k, accum);
        }
        accum.sets += w;

        let artistEntry = accum.artists.get(s.key);
        if (!artistEntry) {
          artistEntry = {
            key: s.key,
            name: s.name,
            sets: 0,
            weightedSets: 0,
            events: new Map(),
          };
          accum.artists.set(s.key, artistEntry);
        }
        artistEntry.sets += s.sets;
        artistEntry.weightedSets += w;
        if (!artistEntry.events.has(e.id)) {
          artistEntry.events.set(e.id, { id: e.id, name: e.name, date: evDate });
        }
      }
    }
  }

  if (accumByGenre.size === 0) {
    return {
      nodes: [],
      nodeByKey: new Map(),
      edges: [],
      neighborsByKey: new Map(),
      families: [],
      totalSeenGenres: 0,
      totalSeenArtists: globalSeenArtists.size,
      shownSeenGenres: 0,
      availableUnseenCount: 0,
      maxArtistCount: 0,
    };
  }

  // Filter out umbrella_fallback genres when the user has at least one specific genre.
  const hasSpecificGenre = [...accumByGenre.keys()].some((k) => vocabByKey.get(k)?.tier !== 'umbrella_fallback');
  const eligibleSeenEntries = [...accumByGenre.values()].filter(
    (entry) => !hasSpecificGenre || vocabByKey.get(entry.key)?.tier !== 'umbrella_fallback',
  );

  const allSeenSorted = eligibleSeenEntries
    .map((entry) => {
      const tax = resolveTaxonomy(entry.key, vocabByKey, shareInfoByKey);
      const artists: ConstellationArtist[] = [...entry.artists.values()]
        .map((a) => ({
          key: a.key,
          name: a.name,
          sets: a.sets,
          weightedSets: a.weightedSets,
          events: sortEventsNewestFirst([...a.events.values()]),
        }))
        .sort((a, b) => b.sets - a.sets || b.weightedSets - a.weightedSets || a.name.localeCompare(b.name));
      return {
        key: entry.key,
        ...tax,
        artistCount: artists.length,
        sets: entry.sets,
        artists,
      };
    })
    .sort((a, b) => b.artistCount - a.artistCount || b.sets - a.sets || a.name.localeCompare(b.name));

  const allSeenKeys = new Set(accumByGenre.keys());
  const totalSeenGenres = allSeenSorted.length;
  const shownSeen = limit === 'all' ? allSeenSorted : allSeenSorted.slice(0, limit);
  const shownSeenKeys = new Set(shownSeen.map((g) => g.key));
  const maxArtistCount = Math.max(1, ...shownSeen.map((g) => g.artistCount));

  // Collect undirected adjacent relations across the vocabulary.
  const adjMap = new Map<string, UndirectedAdj>();
  for (const g of vocabGenres) {
    for (const r of g.relations ?? []) {
      if (r.type !== 'adjacent' || !(r.weight > 0) || g.key === r.target) continue;
      const a = g.key < r.target ? g.key : r.target;
      const b = g.key < r.target ? r.target : g.key;
      const id = `${a}|${b}`;
      const existing = adjMap.get(id);
      if (!existing || r.weight > existing.weight) {
        adjMap.set(id, { a, b, weight: r.weight, origin: r.origin });
      }
    }
  }

  // Find unseen 1-step bridge candidates linked to any kept seen genre at >= UNSEEN_BRIDGE_MIN_WEIGHT.
  const unseenScore = new Map<string, number>();
  for (const rel of adjMap.values()) {
    if (rel.weight < UNSEEN_BRIDGE_MIN_WEIGHT) continue;
    const aShown = shownSeenKeys.has(rel.a);
    const bShown = shownSeenKeys.has(rel.b);
    if (aShown === bShown) continue;
    const otherKey = aShown ? rel.b : rel.a;
    if (allSeenKeys.has(otherKey)) continue;
    const otherVocab = vocabByKey.get(otherKey);
    if (!otherVocab || levelOf(otherVocab) !== 'genre' || otherVocab.tier === 'umbrella_fallback') continue;
    const prev = unseenScore.get(otherKey) ?? 0;
    if (rel.weight > prev) unseenScore.set(otherKey, rel.weight);
  }

  const unseenCandidates = [...unseenScore.entries()]
    .sort((a, b) => b[1] - a[1] || (vocabByKey.get(a[0])?.name ?? a[0]).localeCompare(vocabByKey.get(b[0])?.name ?? b[0]));
  const availableUnseenCount = unseenCandidates.length;

  const nodes: ConstellationNode[] = shownSeen.map((g) => ({
    key: g.key,
    name: g.name,
    familyKey: g.familyKey,
    familyName: g.familyName,
    macroKey: g.macroKey,
    macroName: g.macroName,
    ungrouped: g.ungrouped,
    artistCount: g.artistCount,
    sets: g.sets,
    seen: true,
    unseenBridge: false,
    artists: g.artists,
    x: CONSTELLATION_VIEW_W / 2,
    y: CONSTELLATION_VIEW_H / 2,
    r: 6 + 17 * Math.sqrt(g.artistCount / maxArtistCount),
    labelX: CONSTELLATION_VIEW_W / 2,
    labelY: CONSTELLATION_VIEW_H / 2,
    labelAnchor: 'middle',
    prominent: false,
    color: familyColor(g.familyName, theme),
  }));

  if (includeUnseenBridges) {
    for (const [key] of unseenCandidates.slice(0, MAX_UNSEEN_BRIDGES)) {
      const tax = resolveTaxonomy(key, vocabByKey, shareInfoByKey);
      nodes.push({
        key,
        name: tax.name,
        familyKey: tax.familyKey,
        familyName: tax.familyName,
        macroKey: tax.macroKey,
        macroName: tax.macroName,
        ungrouped: tax.ungrouped,
        artistCount: 0,
        sets: 0,
        seen: false,
        unseenBridge: true,
        artists: [],
        x: CONSTELLATION_VIEW_W / 2,
        y: CONSTELLATION_VIEW_H / 2,
        r: 7,
        labelX: CONSTELLATION_VIEW_W / 2,
        labelY: CONSTELLATION_VIEW_H / 2,
        labelAnchor: 'middle',
        prominent: false,
        color: familyColor(tax.familyName, theme),
      });
    }
  }

  const nodeByKey = new Map<string, ConstellationNode>(nodes.map((n) => [n.key, n]));

  // Mark prominent hub labels.
  const seenNodesSorted = nodes.filter((n) => n.seen).sort((a, b) => b.artistCount - a.artistCount || a.name.localeCompare(b.name));
  const prominentCap = Math.min(20, Math.max(4, Math.ceil(seenNodesSorted.length * 0.28)));
  for (let i = 0; i < Math.min(prominentCap, seenNodesSorted.length); i++) {
    const n = seenNodesSorted[i];
    if (seenNodesSorted.length <= 8 || n.artistCount >= 2) n.prominent = true;
  }

  // Build edges between kept nodes with intra-family fallback.
  const edgeMap = new Map<string, ConstellationEdge>();
  const bestIntraByKey = new Map<string, ConstellationEdge>();
  const bridgeColor = bridgeEdgeColor(theme);

  for (const rel of adjMap.values()) {
    const a = nodeByKey.get(rel.a);
    const b = nodeByKey.get(rel.b);
    if (!a || !b || a.key === b.key) continue;
    const id = `${a.key}|${b.key}`;
    const isIntra = a.familyKey === b.familyKey && !a.ungrouped && !b.ungrouped;

    if (isIntra) {
      const candidate: ConstellationEdge = {
        id,
        source: a.key,
        target: b.key,
        weight: rel.weight,
        kind: 'intra',
        origin: rel.origin,
        color: a.color,
      };
      if (rel.weight >= INTRA_FALLBACK_MIN_WEIGHT) {
        for (const n of [a, b]) {
          const prev = bestIntraByKey.get(n.key);
          if (!prev || rel.weight > prev.weight) bestIntraByKey.set(n.key, candidate);
        }
      }
      if (rel.weight >= INTRA_MIN_WEIGHT) {
        edgeMap.set(id, candidate);
      }
    } else {
      const minW = a.unseenBridge || b.unseenBridge ? UNSEEN_BRIDGE_MIN_WEIGHT : BRIDGE_MIN_WEIGHT;
      if (rel.weight >= minW) {
        edgeMap.set(id, {
          id,
          source: a.key,
          target: b.key,
          weight: rel.weight,
          kind: 'bridge',
          origin: rel.origin,
          color: bridgeColor,
        });
      }
    }
  }

  const hasIntra = new Set<string>();
  for (const ed of edgeMap.values()) {
    if (ed.kind === 'intra') {
      hasIntra.add(ed.source);
      hasIntra.add(ed.target);
    }
  }
  for (const n of nodes) {
    if (!hasIntra.has(n.key)) {
      const fallback = bestIntraByKey.get(n.key);
      if (fallback) edgeMap.set(fallback.id, fallback);
    }
  }

  const edges = [...edgeMap.values()];

  // Build neighbor lookup sorted intra-first, then weight desc.
  const neighborsByKey = new Map<string, ConstellationNeighbor[]>(nodes.map((n) => [n.key, []]));
  for (const ed of edges) {
    neighborsByKey.get(ed.source)!.push({ key: ed.target, weight: ed.weight, kind: ed.kind });
    neighborsByKey.get(ed.target)!.push({ key: ed.source, weight: ed.weight, kind: ed.kind });
  }
  for (const list of neighborsByKey.values()) {
    list.sort((a, b) => (a.kind === b.kind ? b.weight - a.weight : a.kind === 'intra' ? -1 : 1));
  }

  // Family summaries for layout + legend.
  interface FamilySim extends ConstellationFamily {
    cx: number;
    cy: number;
    vx: number;
    vy: number;
  }
  const famMap = new Map<string, FamilySim>();
  for (const n of nodes) {
    let f = famMap.get(n.familyKey);
    if (!f) {
      f = {
        key: n.familyKey,
        name: n.familyName,
        macroName: n.macroName,
        ungrouped: n.ungrouped,
        color: n.color,
        genreCount: 0,
        artistCount: 0,
        cx: CONSTELLATION_VIEW_W / 2,
        cy: CONSTELLATION_VIEW_H / 2,
        vx: 0,
        vy: 0,
      };
      famMap.set(n.familyKey, f);
    }
    f.genreCount += 1;
    f.artistCount += n.artistCount;
  }

  const famList = [...famMap.values()].sort((a, b) => {
    const ia = SEED_FAMILY_ORDER.indexOf(genreKey(a.name));
    const ib = SEED_FAMILY_ORDER.indexOf(genreKey(b.name));
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    return Number(a.ungrouped) - Number(b.ungrouped) || a.macroName.localeCompare(b.macroName) || a.name.localeCompare(b.name);
  });

  // Run deterministic 3-phase layout when there is more than 1 node.
  if (nodes.length === 1) {
    const single = nodes[0];
    single.x = CONSTELLATION_VIEW_W / 2;
    single.y = CONSTELLATION_VIEW_H / 2;
    single.labelX = single.x;
    single.labelY = single.y - single.r - 7;
    single.labelAnchor = 'middle';
  } else if (nodes.length > 1) {
    // Phase A: Family macro-placement
    famList.forEach((f, idx) => {
      if (genreKey(f.name) === 'house') {
        f.cx = CONSTELLATION_VIEW_W * 0.52;
        f.cy = CONSTELLATION_VIEW_H * 0.5;
      } else {
        const angle = -Math.PI * 0.45 + (idx / Math.max(1, famList.length)) * Math.PI * 2;
        f.cx = CONSTELLATION_VIEW_W * 0.5 + Math.cos(angle) * 340;
        f.cy = CONSTELLATION_VIEW_H * 0.5 + Math.sin(angle) * 200;
      }
    });

    const famBridgeWeights = new Map<string, number>();
    for (const ed of edges) {
      if (ed.kind !== 'bridge') continue;
      const fa = nodeByKey.get(ed.source)!.familyKey;
      const fb = nodeByKey.get(ed.target)!.familyKey;
      if (fa === fb) continue;
      const pairKey = fa < fb ? `${fa}|${fb}` : `${fb}|${fa}`;
      famBridgeWeights.set(pairKey, (famBridgeWeights.get(pairKey) ?? 0) + ed.weight);
    }

    for (let step = 0; step < 80; step++) {
      const damp = 0.82;
      for (let i = 0; i < famList.length; i++) {
        const a = famList[i];
        for (let j = i + 1; j < famList.length; j++) {
          const b = famList[j];
          const dx = b.cx - a.cx;
          const dy = b.cy - a.cy;
          const dist = Math.max(30, Math.hypot(dx, dy));
          const rep = 42000 / (dist * dist);
          const fx = (dx / dist) * rep;
          const fy = (dy / dist) * rep;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
        }
      }
      for (const [pairKey, w] of famBridgeWeights.entries()) {
        const [ka, kb] = pairKey.split('|');
        const a = famMap.get(ka)!;
        const b = famMap.get(kb)!;
        const dx = b.cx - a.cx;
        const dy = b.cy - a.cy;
        const dist = Math.max(1, Math.hypot(dx, dy));
        const ideal = 190 - Math.min(80, w * 50);
        const pull = (dist - ideal) * 0.045 * Math.min(2.2, w + 0.5);
        const fx = (dx / dist) * pull;
        const fy = (dy / dist) * pull;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }
      for (const f of famList) {
        f.vx += (CONSTELLATION_VIEW_W / 2 - f.cx) * 0.012;
        f.vy += (CONSTELLATION_VIEW_H / 2 - f.cy) * 0.018;
        f.vx *= damp;
        f.vy *= damp;
        f.cx += Math.max(-24, Math.min(24, f.vx));
        f.cy += Math.max(-18, Math.min(18, f.vy));
      }
    }

    // Phase B: Genre force simulation (240 damped deterministic steps)
    const vx = new Float64Array(nodes.length);
    const vy = new Float64Array(nodes.length);
    const idxByKey = new Map<string, number>();
    const famNodeIndex = new Map<string, number>();

    nodes.forEach((n, i) => {
      idxByKey.set(n.key, i);
      const localIdx = famNodeIndex.get(n.familyKey) ?? 0;
      famNodeIndex.set(n.familyKey, localIdx + 1);
      const f = famMap.get(n.familyKey)!;
      const angle = localIdx * 2.399963229728653;
      const dist = localIdx === 0 ? 0 : 28 + 16 * Math.sqrt(localIdx);
      n.x = f.cx + Math.cos(angle) * dist;
      n.y = f.cy + Math.sin(angle) * dist;
    });

    for (let iter = 0; iter < 240; iter++) {
      const cool = 1 - iter / 270;
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.max(1, Math.hypot(dx, dy));
          const pad = a.r + b.r + 36;
          const rep = ((pad * pad * 2.35) / (dist * dist)) * 0.14;
          const fx = (dx / dist) * rep;
          const fy = (dy / dist) * rep;
          vx[i] -= fx;
          vy[i] -= fy;
          vx[j] += fx;
          vy[j] += fy;
        }
      }

      for (const ed of edges) {
        const ia = idxByKey.get(ed.source)!;
        const ib = idxByKey.get(ed.target)!;
        const a = nodes[ia];
        const b = nodes[ib];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.max(1, Math.hypot(dx, dy));
        const ideal =
          ed.kind === 'intra'
            ? 64 + a.r + b.r + (1 - ed.weight) * 34
            : 128 + a.r + b.r + (1 - ed.weight) * 58;
        const strength = ed.kind === 'intra' ? 0.085 : 0.031;
        const force = (dist - ideal) * strength;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        vx[ia] += fx;
        vy[ia] += fy;
        vx[ib] -= fx;
        vy[ib] -= fy;
      }

      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const f = famMap.get(n.familyKey)!;
        vx[i] += (f.cx - n.x) * 0.045;
        vy[i] += (f.cy - n.y) * 0.045;
        vx[i] += (CONSTELLATION_VIEW_W / 2 - n.x) * 0.0055;
        vy[i] += (CONSTELLATION_VIEW_H / 2 - n.y) * 0.0085;
        vx[i] *= 0.72;
        vy[i] *= 0.72;
        const stepCap = 18 * cool;
        n.x += Math.max(-stepCap, Math.min(stepCap, vx[i]));
        n.y += Math.max(-stepCap, Math.min(stepCap, vy[i]));
      }

      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.max(0.01, Math.hypot(dx, dy));
          const minD = a.r + b.r + 24;
          if (dist < minD) {
            const push = (minD - dist) * 0.5;
            const px = (dx / dist) * push;
            const py = (dy / dist) * push;
            a.x -= px;
            a.y -= py;
            b.x += px;
            b.y += py;
          }
        }
      }
    }

    for (let pass = 0; pass < 15; pass++) {
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.max(0.01, Math.hypot(dx, dy));
          const minD = a.r + b.r + 28;
          if (dist < minD) {
            const push = (minD - dist) * 0.5;
            const px = (dx / dist) * push;
            const py = (dy / dist) * push;
            a.x -= px;
            a.y -= py;
            b.x += px;
            b.y += py;
          }
        }
      }
    }

    // Phase C: Normalize & fit inside canvas with padding
    const padX = 76;
    const padY = 58;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x - n.r);
      maxX = Math.max(maxX, n.x + n.r);
      minY = Math.min(minY, n.y - n.r);
      maxY = Math.max(maxY, n.y + n.r);
    }
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const fitScale = Math.min((CONSTELLATION_VIEW_W - padX * 2) / spanX, (CONSTELLATION_VIEW_H - padY * 2) / spanY, 1.55);
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    for (const n of nodes) {
      n.x = CONSTELLATION_VIEW_W / 2 + (n.x - midX) * fitScale;
      n.y = CONSTELLATION_VIEW_H / 2 + (n.y - midY) * fitScale;
    }

    // Greedy label placement (prefer above, fallback below/right/left)
    const placedBoxes: LabelBox[] = [];
    const priorityNodes = [...nodes].sort((a, b) => b.artistCount - a.artistCount || a.name.localeCompare(b.name));

    for (const n of priorityNodes) {
      const estW = Math.max(38, n.name.length * (n.prominent ? 6.9 : 6.1));
      const estH = 14;
      const candidates: Array<{ lx: number; ly: number; anchor: 'middle' | 'start' | 'end'; box: LabelBox }> = [
        {
          lx: n.x,
          ly: n.y - n.r - 7,
          anchor: 'middle',
          box: { x1: n.x - estW / 2, y1: n.y - n.r - 7 - estH, x2: n.x + estW / 2, y2: n.y - n.r - 7 },
        },
        {
          lx: n.x,
          ly: n.y + n.r + 16,
          anchor: 'middle',
          box: { x1: n.x - estW / 2, y1: n.y + n.r + 4, x2: n.x + estW / 2, y2: n.y + n.r + 4 + estH },
        },
        {
          lx: n.x + n.r + 7,
          ly: n.y + 4,
          anchor: 'start',
          box: { x1: n.x + n.r + 7, y1: n.y - 7, x2: n.x + n.r + 7 + estW, y2: n.y + 7 },
        },
        {
          lx: n.x - n.r - 7,
          ly: n.y + 4,
          anchor: 'end',
          box: { x1: n.x - n.r - 7 - estW, y1: n.y - 7, x2: n.x - n.r - 7, y2: n.y + 7 },
        },
      ];

      let best = candidates[0];
      let bestPenalty = Infinity;
      for (const c of candidates) {
        let penalty = 0;
        for (const box of placedBoxes) penalty += overlapArea(c.box, box) * 10;
        for (const other of nodes) {
          if (other.key === n.key) continue;
          const oBox: LabelBox = {
            x1: other.x - other.r - 2,
            y1: other.y - other.r - 2,
            x2: other.x + other.r + 2,
            y2: other.y + other.r + 2,
          };
          penalty += overlapArea(c.box, oBox) * 6;
        }
        if (c.box.x1 < 6 || c.box.x2 > CONSTELLATION_VIEW_W - 6 || c.box.y1 < 6 || c.box.y2 > CONSTELLATION_VIEW_H - 6) {
          penalty += 900;
        }
        if (penalty < bestPenalty) {
          bestPenalty = penalty;
          best = c;
        }
      }
      n.labelX = best.lx;
      n.labelY = best.ly;
      n.labelAnchor = best.anchor;
      placedBoxes.push(best.box);
    }
  }

  const families: ConstellationFamily[] = famList
    .map(({ key, name, macroName, ungrouped, color, genreCount, artistCount }) => ({
      key,
      name,
      macroName,
      ungrouped,
      color,
      genreCount,
      artistCount,
    }))
    .sort((a, b) => Number(a.ungrouped) - Number(b.ungrouped) || b.artistCount - a.artistCount || a.name.localeCompare(b.name));

  return {
    nodes,
    nodeByKey,
    edges,
    neighborsByKey,
    families,
    totalSeenGenres,
    totalSeenArtists: globalSeenArtists.size,
    shownSeenGenres: shownSeen.length,
    availableUnseenCount,
    maxArtistCount,
  };
}

export function matchingConstellationKeys(model: ConstellationModel, query: string): ConstellationSearchMatch {
  const q = query.trim().toLowerCase();
  if (!q) return { matchedGenreKeys: new Set(), matchedArtistName: null };

  const matchedGenreKeys = new Set<string>();
  let matchedArtistName: string | null = null;

  for (const n of model.nodes) {
    if (n.name.toLowerCase().includes(q) || n.familyName.toLowerCase().includes(q)) {
      matchedGenreKeys.add(n.key);
    }
    for (const a of n.artists) {
      if (a.name.toLowerCase().includes(q)) {
        matchedGenreKeys.add(n.key);
        if (!matchedArtistName) matchedArtistName = a.name;
      }
    }
  }

  return { matchedGenreKeys, matchedArtistName };
}
