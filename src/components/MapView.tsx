import { shareGroup } from '../server/events/genreVocabulary';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Compass, LocateFixed, MapPin, Maximize2, Pause, Play, Route, Table2, X } from 'lucide-react';
import { eventsApi, genresApi, type GenresList, LineupFacts, LineupSummary, LoggedEvent } from '../services/lineupApi';
import { genresByArtist, hasGenreUnder, umbrellaNames } from '../services/genres';
import { eventYear, whenLabel } from '../services/format';
import { activeFilterCount, EMPTY_FILTERS, filterEvents, filterOptions, filtersFromQuery, filtersToQuery, TableFilters } from '../services/table';
import { FilterButton, FilterPanel, FilterSelect } from './ui/FilterControls';
import { FORMAT_GROUP_COLOR, FormatPictograph } from './ui/ConcertIcons';
import { formatGroupOf } from '../shared/formats';
import { eventScale } from '../server/events/scale';
import type { CityPoint } from '../server/events/place';
import {
  geodesicArc,
  mapData,
  MapPlace,
  placeKey,
  placeQuery,
  placeSummary,
  type PlaceSummary,
  playbackYears,
  Points,
  trail,
  trailSummary,
  type TrailSummary,
  travel,
  travelReach,
  yearBuckets,
} from '../services/map';
import { prefersReducedMotion, scrollBehavior } from '../services/motion';
import { EventTitle } from './EventTitle';

interface MapViewProps {
  events: LoggedEvent[];
  lineups: Record<string, LineupSummary>;
  editions: Record<string, LineupFacts>;
  onOpen: (id: string) => void;
  onOpenTable: (query: string) => void;
  // The demo passes its own city coordinates, so it never asks the server.
  pointFor?: (city: string, country?: string) => CityPoint | null;
}

type BasemapMode = 'minimal' | 'streets';
type PlayMode = 'cumulative' | 'single';
type DirectorySort = 'count' | 'alpha' | 'recent';

const control =
  'min-h-11 sm:min-h-9 w-full rounded-control border border-line-strong bg-surface-1 px-2.5 py-1.5 text-sm text-text placeholder:text-text-faint focus:border-accent focus:outline-none';
const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const readThemeLight = (): boolean =>
  typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light';

// Optional CARTO Basemaps key injected at Vite build time (Cloudflare Workers Builds -> Build variables).
// When unset (e.g. local dev or PR previews), Minimal mode falls back to keyless Esri Gray Canvas tiles.
const CARTO_API_KEY = (import.meta.env.VITE_CARTO_API_KEY ?? '').trim();

// City points are kept in this browser so the geocoder is asked once per city.
const CACHE_KEY = 'livearchive.cityPoints.v1';
const loadPoints = (): Points => {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}');
  } catch {
    return {};
  }
};
const savePoints = (p: Points) => {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(p));
  } catch {
    // Storage full or blocked: the map still works, it just asks again next time.
  }
};

// Looks up each city you stored once, a few at a time.
function useCityPoints(events: LoggedEvent[], pointFor?: MapViewProps['pointFor']): Points {
  const [points, setPoints] = useState<Points>(loadPoints);
  const asked = useRef(new Set<string>());
  useEffect(() => {
    const keys = [...new Set(events.map(placeKey).filter((k): k is string => Boolean(k)))].filter(
      (k) => !(k in points) && !asked.current.has(k),
    );
    if (!keys.length) return;
    keys.forEach((k) => asked.current.add(k));
    if (pointFor) {
      setPoints((p) => {
        const next = { ...p };
        for (const k of keys) {
          const { city, country } = placeQuery(k);
          const point = pointFor(city, country);
          if (point) next[k] = point;
        }
        return next;
      });
      return;
    }
    let cancelled = false;
    const queue = [...keys];
    const work = async () => {
      while (queue.length && !cancelled) {
        const key = queue.shift()!;
        const { city, country } = placeQuery(key);
        try {
          const point = await eventsApi.cityPoint(city, country);
          setPoints((p) => {
            const next = { ...p, [key]: point };
            savePoints(next);
            return next;
          });
        } catch {
          // Left out of the map this time; asked again on the next visit.
        }
      }
    };
    void Promise.all([work(), work(), work()]);
    return () => {
      cancelled = true;
    };
  }, [events, points, pointFor]);
  return points;
}

const readQuery = () => filtersFromQuery(window.location.search);
type GenreData = Pick<GenresList, 'genres' | 'vocabulary' | 'map'>;
const NO_GENRES: GenreData = { genres: [], vocabulary: { genres: [] }, map: [] };

export const MapView: React.FC<MapViewProps> = ({ events, lineups, editions, onOpen, onOpenTable, pointFor }) => {
  const [filters, setFilters] = useState<TableFilters>(readQuery);
  const [selected, setSelected] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(() => activeFilterCount(readQuery()) > 0);
  const [playYear, setPlayYear] = useState<number | null>(null);
  const [playMode, setPlayMode] = useState<PlayMode>('cumulative');
  const [playing, setPlaying] = useState(false);
  const [basemap, setBasemap] = useState<BasemapMode>('minimal');
  const [isLight, setIsLight] = useState<boolean>(readThemeLight);
  const [dirSort, setDirSort] = useState<DirectorySort>('count');
  const [showAllCities, setShowAllCities] = useState(false);
  const [genreData, setGenreData] = useState<GenreData>(NO_GENRES);
  const [pickedGenre, setPickedGenre] = useState('');

  // Track theme switches live so CARTO minimal tiles swap cleanly between dark_all and light_all.
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(() => setIsLight(readThemeLight()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    genresApi
      .list()
      .then((r) => setGenreData({ genres: r.genres, vocabulary: r.vocabulary, map: r.map }))
      .catch(() => setGenreData(NO_GENRES));
  }, []);

  const byArtist = useMemo(
    () => genresByArtist(genreData.genres, genreData.vocabulary, genreData.map),
    [genreData],
  );
  const vocabulary = genreData.vocabulary;
  const genreParents = useMemo(
    () =>
      [
        ...new Set(
          events.flatMap((e) => e.seen.flatMap((s) => (byArtist.get(s.key)?.genres ?? []).map((x) => shareGroup(x)))),
        ),
      ].sort(),
    [events, byArtist],
  );
  const genreUmbrellas = useMemo(
    () =>
      [...umbrellaNames(vocabulary)]
        .filter(([key]) => events.some((e) => e.seen.some((s) => hasGenreUnder(byArtist.get(s.key), key, vocabulary))))
        .sort((a, b) => a[1].localeCompare(b[1])),
    [events, byArtist, vocabulary],
  );
  const eventMatchesGenre = useCallback(
    (e: LoggedEvent, picked: string): boolean => {
      if (!picked) return true;
      if (picked.startsWith('u:')) {
        const key = picked.slice(2);
        return e.seen.some((s) => hasGenreUnder(byArtist.get(s.key), key, vocabulary));
      }
      const group = picked.slice(2);
      return e.seen.some((s) => (byArtist.get(s.key)?.genres ?? []).some((x) => shareGroup(x) === group));
    },
    [byArtist, vocabulary],
  );
  const pickedGenreLabel = useMemo(() => {
    if (!pickedGenre) return '';
    if (pickedGenre.startsWith('u:')) {
      return genreUmbrellas.find(([k]) => k === pickedGenre.slice(2))?.[1] ?? pickedGenre.slice(2);
    }
    return pickedGenre.slice(2);
  }, [pickedGenre, genreUmbrellas]);

  const points = useCityPoints(events, pointFor);
  const options = useMemo(() => filterOptions(events), [events]);
  const filtered = useMemo(() => filterEvents(events, filters, lineups, editions), [events, filters, lineups, editions]);
  const years = useMemo(() => playbackYears(filtered), [filtered]);
  const buckets = useMemo(() => yearBuckets(filtered, editions), [filtered, editions]);

  const shown = useMemo(() => {
    if (playYear === null) return filtered;
    if (playMode === 'single') return filtered.filter((e) => eventYear(e) === playYear);
    return filtered.filter((e) => (eventYear(e) ?? Infinity) <= playYear);
  }, [filtered, playYear, playMode]);

  const data = useMemo(() => mapData(shown, points), [shown, points]);
  const all = useMemo(() => mapData(filtered, points), [filtered, points]);
  const counts = useMemo(() => travel(data.places), [data.places]);
  const reach = useMemo(() => travelReach(data.places), [data.places]);

  const summaries = useMemo(() => {
    const out = new Map<string, PlaceSummary>();
    for (const p of data.places) out.set(p.key, placeSummary(p, editions));
    return out;
  }, [data.places, editions]);

  const mappedTotals = useMemo(() => {
    let total = 0;
    let festivals = 0;
    let concerts = 0;
    for (const p of data.places) {
      total += p.events.length;
      const s = summaries.get(p.key);
      if (s) {
        festivals += s.festivals;
        concerts += s.concerts;
      }
    }
    return { total, festivals, concerts };
  }, [data.places, summaries]);

  const stops = useMemo(() => (filters.artist ? trail(shown, filters.artist, points) : []), [shown, filters.artist, points]);
  const trailInfo: TrailSummary = useMemo(() => trailSummary(stops), [stops]);
  const activeArtistName = useMemo(
    () => (filters.artist ? options.artists.find((a) => a.key === filters.artist)?.name ?? filters.artist : ''),
    [filters.artist, options.artists],
  );
  const approximate = useMemo(() => data.places.filter((p) => p.point.match === 'name'), [data.places]);
  const place = useMemo(() => data.places.find((p) => p.key === selected) ?? null, [data.places, selected]);
  const placeInfo = place ? summaries.get(place.key) ?? null : null;

  const set = (patch: Partial<TableFilters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPlayYear(null);
    setPlaying(false);
  };
  const year = (s: string) => (s ? Number(s) : undefined);

  useEffect(() => {
    const q = filtersToQuery(filters);
    window.history.replaceState(null, '', `${window.location.pathname}?view=map${q ? `&${q}` : ''}`);
  }, [filters]);

  // Year playback: one year a second, stepping across the years present.
  useEffect(() => {
    if (!playing) return;
    const next = playYear === null ? years[0] : years.find((y) => y > playYear);
    if (next === undefined) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setPlayYear(next), playYear === null ? 0 : 950);
    return () => clearTimeout(t);
  }, [playing, playYear, years]);

  // The map itself, made once.
  const stageRef = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const tileGroup = useRef<L.LayerGroup | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!box.current || map.current) return;
    map.current = L.map(box.current, { worldCopyJump: true, zoomControl: true, attributionControl: false }).setView([30, -40], 2);
    tileGroup.current = L.layerGroup().addTo(map.current);
    layer.current = L.layerGroup().addTo(map.current);
    return () => {
      map.current?.remove();
      map.current = null;
      tileGroup.current = null;
      layer.current = null;
    };
  }, []);

  // Swap basemap cleanly on Minimal/Streets toggle or Dark/Light theme switch.
  useEffect(() => {
    const group = tileGroup.current;
    if (!group) return;
    group.clearLayers();
    if (basemap === 'minimal') {
      if (CARTO_API_KEY) {
        const style = isLight ? 'light_all' : 'dark_all';
        const carto = L.tileLayer(
          `https://{s}.basemaps.cartocdn.com/rastertiles/${style}/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(CARTO_API_KEY)}`,
          { subdomains: 'abcd', maxZoom: 20 },
        );
        carto.addTo(group);
        carto.bringToBack();
      } else {
        const variant = isLight ? 'World_Light_Gray' : 'World_Dark_Gray';
        const base = L.tileLayer(
          `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/${variant}_Base/MapServer/tile/{z}/{y}/{x}`,
          { maxZoom: 16 },
        );
        const labels = L.tileLayer(
          `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/${variant}_Reference/MapServer/tile/{z}/{y}/{x}`,
          { maxZoom: 16 },
        );
        base.addTo(group);
        labels.addTo(group);
        base.bringToBack();
      }
    } else {
      const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        className: 'map-tiles-osm',
        maxZoom: 19,
      });
      osm.addTo(group);
      osm.bringToBack();
    }
  }, [basemap, isLight]);

  const fitAll = useCallback(() => {
    if (!map.current || !all.places.length) return;
    const bounds = L.latLngBounds(all.places.map((p) => [p.point.lat, p.point.lon] as L.LatLngTuple));
    map.current.fitBounds(bounds.pad(0.22), { maxZoom: 9, animate: !prefersReducedMotion() });
  }, [all.places]);

  const flyToPlace = useCallback(
    (p: MapPlace, opts?: { zoom?: number; scrollToMap?: boolean }) => {
      setSelected(p.key);
      if (map.current) {
        const currentZoom = map.current.getZoom();
        const targetZoom = opts?.zoom ?? Math.max(currentZoom, 7);
        map.current.flyTo([p.point.lat, p.point.lon], targetZoom, {
          animate: !prefersReducedMotion(),
          duration: 0.65,
        });
      }
      if (opts?.scrollToMap && stageRef.current) {
        stageRef.current.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest' });
      }
    },
    [],
  );

  // Dual-accent graphic markers, count labels on major hubs, and curved geodesic artist trails.
  useEffect(() => {
    const group = layer.current;
    if (!group) return;
    group.clearLayers();
    const max = Math.max(1, ...data.places.map((p) => p.events.length));

    // Draw geodesic route underneath markers so dots and stop badges stay clickable on top.
    if (stops.length > 1) {
      for (let i = 1; i < stops.length; i++) {
        const a: [number, number] = [stops[i - 1].point.lat, stops[i - 1].point.lon];
        const b: [number, number] = [stops[i].point.lat, stops[i].point.lon];
        const arc = geodesicArc(a, b, 26);
        L.polyline(arc, { className: 'map-route-under', weight: 5, opacity: 0.55, interactive: false }).addTo(group);
        L.polyline(arc, { className: 'map-route', weight: 2.25, opacity: 0.92, dashArray: '6 5', interactive: false }).addTo(group);
      }
    }

    for (const p of [...data.places].reverse()) {
      const n = p.events.length;
      const summary = summaries.get(p.key);
      const tone = summary?.tone ?? 'concert';
      const isSelected = p.key === selected;
      const hasMatch = !pickedGenre || p.events.some((e) => eventMatchesGenre(e, pickedGenre));
      const radius = 6.5 + 16.5 * Math.sqrt(n / max);

      // Concentric outer halo for mixed (concert + festival) hubs.
      if (tone === 'mixed') {
        L.circleMarker([p.point.lat, p.point.lon], {
          radius: radius + 3.5,
          className: 'map-place-ring',
          weight: 1.5,
          opacity: pickedGenre ? (hasMatch ? 0.85 : 0.16) : 0.78,
          fillOpacity: 0,
          interactive: false,
        }).addTo(group);
      }

      if (isSelected) {
        L.circleMarker([p.point.lat, p.point.lon], {
          radius: radius + 7,
          className: 'map-place-selected-ring',
          weight: 2,
          opacity: 0.95,
          fillOpacity: 0,
          interactive: false,
        }).addTo(group);
      }

      const baseClass =
        tone === 'festival' ? 'map-place-festival' : tone === 'mixed' ? 'map-place-mixed' : 'map-place';
      const parts: string[] = [];
      if (summary?.concerts) parts.push(plural(summary.concerts, 'concert'));
      if (summary?.festivals) parts.push(plural(summary.festivals, 'festival'));
      const breakdown = parts.length ? `<div style="opacity:0.75;font-size:11px;margin-top:2px;">${escapeHtml(parts.join(' · '))}</div>` : '';
      const approxNote =
        p.point.match === 'name'
          ? '<div style="opacity:0.65;font-size:10px;margin-top:2px;">Placed by name only</div>'
          : '';
      const tipHtml = `<div><strong style="font-weight:700;">${escapeHtml(p.city)}</strong> <span style="font-family:var(--font-mono);opacity:0.8;">· ${escapeHtml(plural(n, 'show'))}</span>${breakdown}${approxNote}</div>`;

      L.circleMarker([p.point.lat, p.point.lon], {
        radius,
        className: isSelected ? `${baseClass} is-selected` : baseClass,
        weight: isSelected ? 2.5 : 1.5,
        opacity: pickedGenre ? (hasMatch ? 1 : 0.25) : 0.95,
        fillOpacity: pickedGenre ? (hasMatch ? 0.82 : 0.12) : 0.72,
      })
        .bindTooltip(tipHtml, { className: 'map-tip', direction: 'top', offset: [0, -Math.round(radius)] })
        .on('click', () => setSelected(p.key))
        .addTo(group);

      // Show show-count numerals right inside larger hubs so density reads at a glance.
      if (n >= 2 && radius >= 11 && (!pickedGenre || hasMatch)) {
        L.marker([p.point.lat, p.point.lon], {
          interactive: false,
          icon: L.divIcon({
            className: 'map-count-icon',
            html: `<span class="map-count-label${tone === 'festival' ? ' is-festival' : ''}">${n}</span>`,
            iconSize: [24, 16],
            iconAnchor: [12, 8],
          }),
        }).addTo(group);
      }
    }

    // Numbered square stop badges for an active artist trail (1, 2, 3...).
    if (stops.length > 0) {
      const seenAtPoint = new Map<string, number>();
      stops.forEach((s, idx) => {
        const ptKey = `${s.point.lat.toFixed(3)},${s.point.lon.toFixed(3)}`;
        const stack = seenAtPoint.get(ptKey) ?? 0;
        seenAtPoint.set(ptKey, stack + 1);
        const offsetX = 12 + stack * 14;
        const offsetY = -12;
        const tip = `<div><strong style="font-weight:700;">#${idx + 1} · ${escapeHtml(s.event.city ?? '')}</strong><div style="opacity:0.8;font-size:11px;">${escapeHtml(whenLabel(s.event) ?? 'Date unknown')}</div></div>`;
        L.marker([s.point.lat, s.point.lon], {
          icon: L.divIcon({
            className: 'map-stop-icon',
            html: `<span class="map-stop-badge">${idx + 1}</span>`,
            iconSize: [20, 20],
            iconAnchor: [-offsetX + 10, -offsetY + 10],
          }),
        })
          .bindTooltip(tip, { className: 'map-tip', direction: 'top' })
          .on('click', () => {
            const k = placeKey(s.event);
            if (k) setSelected(k);
          })
          .addTo(group);
      });
    }
  }, [data, summaries, selected, stops, pickedGenre, eventMatchesGenre]);

  // Fit to the filtered places when filters or resolved places change, not during playback.
  useEffect(() => {
    if (!map.current || !all.places.length) return;
    const bounds = L.latLngBounds(all.places.map((p) => [p.point.lat, p.point.lon] as L.LatLngTuple));
    map.current.fitBounds(bounds.pad(0.22), { maxZoom: 9, animate: !prefersReducedMotion() });
  }, [all.places.length, filters]);

  const tableQuery = filtersToQuery({ ...filters, sort: EMPTY_FILTERS.sort, desc: EMPTY_FILTERS.desc });

  const genreCapital = useMemo(() => {
    if (!pickedGenre || !pickedGenreLabel) return null;
    let totalMatching = 0;
    const ranked = data.places
      .map((p) => {
        const count = p.events.filter((e) => eventMatchesGenre(e, pickedGenre)).length;
        totalMatching += count;
        return { place: p, count };
      })
      .filter((x) => x.count >= 3)
      .sort((a, b) => b.count - a.count || a.place.city.localeCompare(b.place.city));
    if (!ranked.length) return null;
    const top = ranked[0];
    const pct = totalMatching > 0 ? Math.round((top.count / totalMatching) * 100) : 0;
    return { place: top.place, count: top.count, pct };
  }, [pickedGenre, pickedGenreLabel, data.places, eventMatchesGenre]);

  const sortedPlaces = useMemo(() => {
    const list = [...data.places];
    if (dirSort === 'alpha') return list.sort((a, b) => a.city.localeCompare(b.city));
    if (dirSort === 'recent') {
      return list.sort((a, b) => {
        const ay = summaries.get(a.key)?.lastYear ?? 0;
        const by = summaries.get(b.key)?.lastYear ?? 0;
        return by - ay || b.events.length - a.events.length || a.city.localeCompare(b.city);
      });
    }
    return list;
  }, [data.places, dirSort, summaries]);

  const maxCityEvents = Math.max(1, ...data.places.map((p) => p.events.length));
  const maxBucket = Math.max(1, ...buckets.map((b) => b.count));
  const peakBucketYear = buckets.reduce<number | null>((best, b) => (b.count === maxBucket && maxBucket > 0 ? b.year : best), null);
  const visibleDirectory = showAllCities ? sortedPlaces : sortedPlaces.slice(0, 12);

  return (
    <div className="space-y-4">
      {/* Toolbar: Search + Genre + Quick Artist Trail + Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={filters.q}
          onChange={(e) => set({ q: e.target.value })}
          placeholder="Events, venues, acts, cities, people"
          aria-label="Search map events"
          className={`${control} min-w-[180px] flex-1 py-2`}
        />
        {(genreParents.length > 0 || genreUmbrellas.length > 0) && (
          <select
            aria-label="Genre"
            value={pickedGenre}
            onChange={(e) => setPickedGenre(e.target.value)}
            className="min-h-11 shrink-0 rounded-control border border-line-strong bg-surface-1 px-3 py-2 text-sm text-text focus:border-accent focus:outline-none sm:min-h-9"
          >
            <option value="">All genres</option>
            {genreParents.map((p) => (
              <option key={p} value={`g:${p}`}>
                {p}
              </option>
            ))}
            {genreUmbrellas.length > 0 && (
              <optgroup label="Including related genres">
                {genreUmbrellas.map(([key, name]) => (
                  <option key={key} value={`u:${key}`}>
                    {name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        )}
        {options.artists.length > 0 && (
          <select
            aria-label="Artist trail"
            value={filters.artist}
            onChange={(e) => set({ artist: e.target.value })}
            className="min-h-11 max-w-[200px] shrink-0 rounded-control border border-line-strong bg-surface-1 px-3 py-2 text-sm text-text focus:border-accent focus:outline-none sm:min-h-9"
          >
            <option value="">Artist trail…</option>
            {options.artists.map((a) => (
              <option key={a.key} value={a.key}>
                {a.name}
              </option>
            ))}
          </select>
        )}
        <FilterButton open={showFilters} count={activeFilterCount(filters)} onClick={() => setShowFilters((s) => !s)} />
      </div>

      {showFilters && (
        <FilterPanel>
          <div className="flex flex-wrap items-center gap-1.5">
            <FilterSelect
              name="From year"
              value={filters.yearFrom ? String(filters.yearFrom) : ''}
              onChange={(v) => set({ yearFrom: year(v) })}
              options={options.years.map((y) => ({ value: String(y), label: String(y) }))}
            />
            <FilterSelect
              name="To year"
              value={filters.yearTo ? String(filters.yearTo) : ''}
              onChange={(v) => set({ yearTo: year(v) })}
              options={options.years.map((y) => ({ value: String(y), label: String(y) }))}
            />
            <FilterSelect
              name="Saw"
              value={filters.artist}
              onChange={(v) => set({ artist: v })}
              options={options.artists.map((a) => ({ value: a.key, label: a.name }))}
            />
            <FilterSelect
              name="Type"
              value={filters.kind === 'any' ? '' : filters.kind}
              onChange={(v) => set({ kind: (v || 'any') as TableFilters['kind'] })}
              options={[
                { value: 'concert', label: 'Concert' },
                { value: 'festival', label: 'Festival' },
                { value: 'unknown', label: 'Not known yet' },
              ]}
            />
            {options.formats.length > 0 && (
              <FilterSelect name="Format" value={filters.format} onChange={(v) => set({ format: v })} options={options.formats.map((v) => ({ value: v, label: v }))} />
            )}
            {options.settings.length > 0 && (
              <FilterSelect name="Setting" value={filters.setting} onChange={(v) => set({ setting: v })} options={options.settings.map((v) => ({ value: v, label: v }))} />
            )}
            {options.badges.length > 0 && (
              <FilterSelect name="Badge" value={filters.badge} onChange={(v) => set({ badge: v })} options={options.badges} />
            )}
            {options.series.length > 0 && (
              <FilterSelect name="Series" value={filters.series} onChange={(v) => set({ series: v })} options={options.series.map((v) => ({ value: v, label: v }))} />
            )}
            {options.companions.length > 0 && (
              <FilterSelect
                name="Went with"
                value={filters.companion}
                onChange={(v) => set({ companion: v })}
                options={options.companions.map((v) => ({ value: v, label: v }))}
              />
            )}
          </div>
        </FilterPanel>
      )}

      {/* Atlas Masthead Scorecard */}
      <dl
        aria-label="Travel atlas summary"
        className={`grid grid-cols-2 gap-2 sm:grid-cols-3 ${stops.length > 0 || reach.furthest ? 'lg:grid-cols-5' : 'lg:grid-cols-4'}`}
      >
        <div className="rounded-card border border-line bg-surface-1 px-3.5 py-2.5">
          <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">Cities</dt>
          <dd className="mt-1 flex items-baseline gap-2">
            <span className="poster-head text-3xl leading-none tabular-nums text-text">{counts.cities}</span>
            {data.pending > 0 && <span className="font-mono text-[10px] text-text-muted">+{data.pending} placing</span>}
          </dd>
        </div>
        <div className="rounded-card border border-line bg-surface-1 px-3.5 py-2.5">
          <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">States / Regions</dt>
          <dd className="mt-1 poster-head text-3xl leading-none tabular-nums text-text">{counts.regions}</dd>
        </div>
        <div className="rounded-card border border-line bg-surface-1 px-3.5 py-2.5">
          <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">Countries</dt>
          <dd className="mt-1 poster-head text-3xl leading-none tabular-nums text-text">{counts.countries}</dd>
        </div>
        <div className="rounded-card border border-line bg-surface-1 px-3.5 py-2.5">
          <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">Mapped shows</dt>
          <dd className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="poster-head text-3xl leading-none tabular-nums text-text">{mappedTotals.total}</span>
            {(mappedTotals.concerts > 0 || mappedTotals.festivals > 0) && (
              <span className="font-mono text-[10px] tabular-nums text-text-muted">
                {mappedTotals.concerts > 0 && <span>{mappedTotals.concerts}c</span>}
                {mappedTotals.concerts > 0 && mappedTotals.festivals > 0 && ' · '}
                {mappedTotals.festivals > 0 && <span className="text-second">{mappedTotals.festivals}f</span>}
              </span>
            )}
          </dd>
        </div>
        {stops.length > 0 ? (
          <div
            className="col-span-2 rounded-card border border-line border-l-2 bg-surface-1 px-3.5 py-2.5 sm:col-span-1"
            style={{ borderLeftColor: 'var(--la-second)' }}
          >
            <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-second">Trail span</dt>
            <dd className="mt-1 flex flex-wrap items-baseline gap-x-2">
              <span className="poster-head text-3xl leading-none tabular-nums text-text">
                {trailInfo.totalMiles > 0 ? `${trailInfo.totalMiles.toLocaleString()} mi` : plural(stops.length, 'stop')}
              </span>
              <span className="font-mono text-[10px] tabular-nums text-text-muted">
                {plural(stops.length, 'stop')} · {plural(trailInfo.distinctCities, 'city', 'cities')}
              </span>
            </dd>
          </div>
        ) : reach.furthest && reach.homeBase ? (
          <button
            type="button"
            onClick={() => {
              const target = data.places.find((p) => p.key === reach.furthest?.key);
              if (target) flyToPlace(target);
            }}
            className="group col-span-2 rounded-card border border-line bg-surface-1 px-3.5 py-2.5 text-left transition-colors hover:bg-row-hover motion-reduce:transition-none sm:col-span-1"
          >
            <dt className="flex items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">
              <Compass className="h-3 w-3 text-second" aria-hidden="true" />
              Furthest trip
            </dt>
            <dd className="mt-1">
              <span className="poster-head block text-3xl leading-none tabular-nums text-text group-hover:text-accent">
                {reach.furthest.miles.toLocaleString()} mi
              </span>
              <span className="mt-0.5 block truncate font-mono text-[10px] text-text-muted">
                {reach.furthest.city} from {reach.homeBase.city.split(',')[0]}
              </span>
            </dd>
          </button>
        ) : null}
      </dl>

      {/* Genre Capital Editorial Callout */}
      {genreCapital && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line border-l-2 bg-surface-1 px-4 py-2.5"
          style={{ borderLeftColor: 'var(--la-accent-fill)' }}
        >
          <div className="min-w-0">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-widest text-accent">Genre capital</p>
            <p className="text-sm text-text">
              Your <span className="font-semibold">{pickedGenreLabel.toLowerCase()}</span> city is{' '}
              <span className="font-display text-base font-semibold">{genreCapital.place.city}</span>{' '}
              <span className="font-mono text-xs tabular-nums text-text-muted">
                · {plural(genreCapital.count, 'show')} ({genreCapital.pct}%)
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => flyToPlace(genreCapital.place)}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-control bg-accent-tint px-3 py-1.5 font-mono text-xs font-semibold text-accent hover:brightness-110"
          >
            <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
            Fly to {genreCapital.place.city.split(',')[0]}
          </button>
        </div>
      )}

      {/* Full-Width Map Stage */}
      <div ref={stageRef} className="space-y-0">
        <div className="relative isolate overflow-hidden rounded-card border border-line bg-sunken">
          <div ref={box} className="h-[62vh] min-h-[360px] max-h-[680px] w-full bg-sunken" />

          {/* Top-right playback year stamp */}
          {playYear !== null && (
            <div className="pointer-events-none absolute right-3 top-3 z-[500] rounded-card border border-line-strong bg-surface-1/95 px-3.5 py-2 backdrop-blur-sm">
              <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-second">
                {playMode === 'single' ? 'Single year' : 'Through'}
              </div>
              <div className="poster-head text-4xl leading-none tabular-nums text-text">{playYear}</div>
              <div className="mt-1 font-mono text-[10px] tabular-nums text-text-muted">
                {plural(counts.cities, 'city', 'cities')} · {plural(mappedTotals.total, 'show')}
              </div>
            </div>
          )}

          {/* Bottom-left Legend + Basemap Toggle + Fit All */}
          <div className="pointer-events-auto absolute bottom-2 left-2 z-[450] flex flex-wrap items-center gap-2 rounded-card border border-line-strong bg-surface-1/95 px-2.5 py-1.5 text-[11px] text-text-muted backdrop-blur-sm">
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider">
              <span className="h-2.5 w-2.5 rounded-full bg-accent-fill" aria-hidden="true" />
              Concert
            </span>
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider">
              <span className="h-2.5 w-2.5 rounded-full bg-second" aria-hidden="true" />
              Festival
            </span>
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider">
              <span
                className="h-2.5 w-2.5 rounded-full bg-accent-fill ring-1 ring-offset-1 ring-offset-surface-1"
                style={{ '--tw-ring-color': 'var(--la-second)' } as React.CSSProperties}
                aria-hidden="true"
              />
              Both
            </span>
            <span className="hidden h-3 w-px bg-line-strong sm:inline-block" aria-hidden="true" />
            <div className="inline-flex rounded-control border border-line bg-surface-2 p-0.5" role="group" aria-label="Basemap style">
              {(['minimal', 'streets'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setBasemap(m)}
                  aria-pressed={basemap === m}
                  className={`rounded-control px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider transition-colors motion-reduce:transition-none ${
                    basemap === m ? 'bg-accent-fill text-on-accent' : 'text-text-muted hover:text-text'
                  }`}
                >
                  {m === 'minimal' ? 'Minimal' : 'Streets'}
                </button>
              ))}
            </div>
            {all.places.length > 0 && (
              <button
                type="button"
                onClick={fitAll}
                className="inline-flex items-center gap-1 rounded-control px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-text-muted hover:bg-surface-2 hover:text-text"
              >
                <Maximize2 className="h-3 w-3" aria-hidden="true" />
                Fit all
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenTable(tableQuery)}
              className="inline-flex items-center gap-1 rounded-control px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-text-muted hover:bg-surface-2 hover:text-text"
            >
              <Table2 className="h-3 w-3" aria-hidden="true" />
              Table
            </button>
          </div>

          {/* Bottom-right Attribution */}
          <div className="pointer-events-auto absolute bottom-1 right-1 z-[400] rounded-control bg-surface-1/90 px-1.5 py-0.5 font-mono text-[10px] text-text-muted">
            {basemap === 'minimal' && !CARTO_API_KEY ? (
              <>
                &copy;{' '}
                <a href="https://www.esri.com/" target="_blank" rel="noreferrer" className="text-text underline">
                  Esri
                </a>
                , HERE, Garmin,{' '}
                <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="text-text underline">
                  OpenStreetMap
                </a>
              </>
            ) : (
              <>
                &copy;{' '}
                <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="text-text underline">
                  OpenStreetMap
                </a>
                {basemap === 'minimal' && (
                  <>
                    {' · '}
                    &copy;{' '}
                    <a href="https://carto.com/attributions" target="_blank" rel="noreferrer" className="text-text underline">
                      CARTO
                    </a>
                  </>
                )}
              </>
            )}
          </div>
        </div>

        {/* Interactive Year Scrubber Bar */}
        {buckets.length > 1 && (
          <div className="border-x border-b border-line bg-surface-1 px-3.5 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (playing) setPlaying(false);
                    else {
                      if (playYear !== null && playYear >= years[years.length - 1]) setPlayYear(null);
                      setPlaying(true);
                    }
                  }}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-control bg-accent-fill px-3 py-1 font-mono text-xs font-semibold text-on-accent hover:brightness-110"
                >
                  {playing ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
                  {playing ? 'Pause' : playYear === null ? 'Play years' : 'Resume'}
                </button>
                <div className="inline-flex rounded-control border border-line bg-surface-2 p-0.5" role="group" aria-label="Year scrubber mode">
                  {(['cumulative', 'single'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setPlayMode(m)}
                      aria-pressed={playMode === m}
                      className={`rounded-control px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider transition-colors motion-reduce:transition-none ${
                        playMode === m ? 'bg-surface-1 text-text shadow-xs' : 'text-text-muted hover:text-text'
                      }`}
                    >
                      {m === 'cumulative' ? 'Through year' : 'Single year'}
                    </button>
                  ))}
                </div>
                {playYear !== null && (
                  <button
                    type="button"
                    onClick={() => {
                      setPlaying(false);
                      setPlayYear(null);
                    }}
                    className="inline-flex min-h-9 items-center gap-1 rounded-control px-2 font-mono text-xs text-text-muted hover:bg-surface-2 hover:text-text"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    All years
                  </button>
                )}
              </div>
              <span className="font-mono text-[10px] uppercase tracking-wider text-text-faint">
                {playYear === null
                  ? `${buckets[0].year}–${buckets[buckets.length - 1].year} · click a year to scrub`
                  : playMode === 'single'
                    ? `Showing ${playYear} only`
                    : `Showing ${buckets[0].year}–${playYear}`}
              </span>
            </div>
            <div className="flex items-end gap-1 pt-1" role="group" aria-label="Scrub map by year">
              {buckets.map((b, i) => {
                const active =
                  playYear === null ||
                  (playMode === 'single' ? b.year === playYear : b.year <= playYear);
                const isPicked = playYear === b.year;
                const isPeak = b.year === peakBucketYear;
                const showTick = buckets.length <= 14 || i === 0 || i === buckets.length - 1 || b.year % 5 === 0 || isPicked;
                return (
                  <button
                    key={b.year}
                    type="button"
                    onClick={() => {
                      setPlaying(false);
                      setPlayYear((cur) => (cur === b.year ? null : b.year));
                    }}
                    aria-pressed={isPicked}
                    aria-label={`${b.year}: ${plural(b.count, 'show')}`}
                    title={`${b.year}: ${plural(b.count, 'show')}`}
                    className="group flex min-w-0 flex-1 flex-col items-center gap-1 focus:outline-none"
                  >
                    <span className="flex h-7 w-full items-end bg-surface-2/70 px-px">
                      <span
                        className={`block w-full transition-all motion-reduce:transition-none ${
                          !active
                            ? 'bg-surface-3 opacity-45'
                            : isPicked || isPeak
                              ? 'bg-second'
                              : 'bg-accent-fill group-hover:brightness-125'
                        }`}
                        style={{ height: `${Math.max(16, Math.round((b.count / maxBucket) * 100))}%` }}
                      />
                    </span>
                    <span
                      className={`font-mono text-[10px] leading-none tabular-nums ${
                        isPicked
                          ? 'font-bold text-second'
                          : active
                            ? 'text-text-muted group-hover:text-text'
                            : 'text-text-faint opacity-50'
                      }`}
                    >
                      {showTick ? (buckets.length > 10 ? `'${String(b.year).slice(2)}` : b.year) : '·'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Selected City Dossier */}
      {place && placeInfo && (
        <PlaceDossier
          place={place}
          summary={placeInfo}
          editions={editions}
          onOpen={onOpen}
          onZoom={() => flyToPlace(place, { zoom: 11 })}
          onClose={() => setSelected(null)}
          onOpenTable={onOpenTable}
        />
      )}

      {/* Artist Trail Stop Strip */}
      {stops.length > 0 && (
        <section className="space-y-3 rounded-card border border-line bg-surface-1 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-baseline gap-2.5">
              <h2 className="poster-head flex items-center gap-2 text-2xl text-text">
                <Route className="h-4 w-4 text-second" aria-hidden="true" />
                Trail: {activeArtistName}
              </h2>
              <span className="font-mono text-xs tabular-nums text-text-muted">
                {plural(stops.length, 'stop')} · {plural(trailInfo.distinctCities, 'city', 'cities')}
                {trailInfo.totalMiles > 0 && ` · ${trailInfo.totalMiles.toLocaleString()} mi`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => set({ artist: '' })}
              className="inline-flex min-h-9 items-center gap-1 rounded-control px-2 font-mono text-xs text-text-muted hover:bg-surface-2 hover:text-text"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              Clear trail
            </button>
          </div>
          <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {trailInfo.legs.map(({ stop, legMiles }, i) => {
              const stopPlaceKey = placeKey(stop.event);
              return (
                <li
                  key={stop.event.id}
                  className="flex items-start gap-2.5 rounded-card border border-line bg-surface-2 p-2.5 transition-colors hover:bg-row-hover motion-reduce:transition-none"
                >
                  <button
                    type="button"
                    onClick={() => {
                      const target = stopPlaceKey ? data.places.find((p) => p.key === stopPlaceKey) : undefined;
                      if (target) flyToPlace(target, { zoom: 8, scrollToMap: true });
                    }}
                    title={`Fly map to ${stop.event.city}`}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-control bg-second font-mono text-xs font-extrabold tabular-nums text-on-second hover:brightness-110"
                  >
                    {String(i + 1).padStart(2, '0')}
                  </button>
                  <button type="button" onClick={() => onOpen(stop.event.id)} className="min-w-0 flex-1 text-left">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate font-display text-sm font-semibold text-text hover:text-accent">
                        {stop.event.city}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] tabular-nums text-text-muted">
                        {whenLabel(stop.event) ?? 'Date unknown'}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
                      {stop.event.venue && <span className="truncate">{stop.event.venue}</span>}
                      {legMiles !== null && (
                        <span className="font-mono text-[10px] font-semibold tabular-nums text-second">
                          +{legMiles.toLocaleString()} mi
                        </span>
                      )}
                    </div>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {/* Ranked City Directory (Full-Width Atlas Below Map) */}
      {sortedPlaces.length > 0 && (
        <section className="space-y-3 rounded-card border border-line bg-surface-1 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-baseline gap-2.5">
              <h2 className="poster-head text-2xl text-text">City Atlas</h2>
              <span className="font-mono text-xs tabular-nums text-text-muted">
                {plural(sortedPlaces.length, 'city', 'cities')} mapped
              </span>
            </div>
            <div className="inline-flex rounded-control border border-line bg-surface-2 p-0.5" role="group" aria-label="Sort cities">
              {([
                ['count', 'Most shows'],
                ['recent', 'Recent'],
                ['alpha', 'A–Z'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setDirSort(key)}
                  aria-pressed={dirSort === key}
                  className={`rounded-control px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider transition-colors motion-reduce:transition-none ${
                    dirSort === key ? 'bg-surface-1 text-text shadow-xs' : 'text-text-muted hover:text-text'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {visibleDirectory.map((p, idx) => {
              const s = summaries.get(p.key);
              const isSelected = p.key === selected;
              const isTop = dirSort === 'count' && idx === 0 && p.events.length > 0;
              const barPct = Math.max(8, Math.round((p.events.length / maxCityEvents) * 100));
              const span =
                s?.firstYear && s?.lastYear
                  ? s.firstYear === s.lastYear
                    ? String(s.firstYear)
                    : `${s.firstYear}–${s.lastYear}`
                  : null;
              const topVenue = s?.venues[0];
              const matchesGenre = !pickedGenre || p.events.some((e) => eventMatchesGenre(e, pickedGenre));
              return (
                <li key={p.key}>
                  <button
                    type="button"
                    onClick={() => flyToPlace(p, { scrollToMap: true })}
                    aria-pressed={isSelected}
                    className={`group flex h-full w-full flex-col justify-between gap-2 rounded-card border border-line p-3 text-left transition-colors motion-reduce:transition-none ${
                      isSelected ? 'bg-accent-tint' : 'bg-surface-2 hover:bg-row-hover'
                    } ${!matchesGenre ? 'opacity-45' : ''}`}
                    style={
                      isSelected
                        ? { borderLeftWidth: '3px', borderLeftColor: 'var(--la-accent-fill)' }
                        : s?.tone === 'festival'
                          ? { borderLeftWidth: '3px', borderLeftColor: 'var(--la-second)' }
                          : undefined
                    }
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[10px] font-bold tabular-nums text-text-faint">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <span className="truncate font-display text-base font-semibold text-text group-hover:text-accent">
                            {p.city}
                          </span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-text-muted">
                          {topVenue && <span className="truncate">{topVenue.name}</span>}
                          {span && <span className="font-mono text-[10px] tabular-nums text-text-faint">{span}</span>}
                        </div>
                      </div>
                      <span
                        className={`poster-head shrink-0 text-3xl leading-none tabular-nums ${
                          isTop || s?.tone === 'festival' ? 'text-second' : 'text-text'
                        }`}
                      >
                        {p.events.length}
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      <div className="h-1.5 w-full bg-surface-3">
                        <div
                          className={`h-1.5 ${isTop || s?.tone === 'festival' ? 'bg-second' : 'bg-accent-fill'}`}
                          style={{ width: `${barPct}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 font-mono text-[10px] tabular-nums text-text-muted">
                        <span className="flex items-center gap-2">
                          {s && s.concerts > 0 && (
                            <span className="inline-flex items-center gap-1">
                              <span className="h-1.5 w-1.5 rounded-full bg-accent-fill" aria-hidden="true" />
                              {plural(s.concerts, 'concert')}
                            </span>
                          )}
                          {s && s.festivals > 0 && (
                            <span className="inline-flex items-center gap-1 text-second">
                              <span className="h-1.5 w-1.5 rounded-full bg-second" aria-hidden="true" />
                              {plural(s.festivals, 'festival')}
                            </span>
                          )}
                        </span>
                        {s && s.distinctActs > 0 && <span className="text-text-faint">{plural(s.distinctActs, 'act')}</span>}
                      </div>
                    </div>
                  </button>
                </li>
              );
            })}
          </ol>

          {sortedPlaces.length > 12 && (
            <button
              type="button"
              onClick={() => setShowAllCities((v) => !v)}
              className="inline-flex min-h-9 items-center rounded-control border border-line-strong bg-surface-2 px-3 py-1.5 font-mono text-xs font-semibold text-text hover:bg-row-hover"
            >
              {showAllCities ? 'Show top 12 cities' : `Show all ${sortedPlaces.length} cities`}
            </button>
          )}
        </section>
      )}

      {/* Data-gap honesty footer */}
      {(data.noCity > 0 || data.notFound.length > 0 || approximate.length > 0) && (
        <div className="hatch space-y-1 rounded-card border border-line bg-surface-1 px-3.5 py-2.5 text-xs text-text-muted">
          {data.noCity > 0 && (
            <p>{plural(data.noCity, 'event')} without a city not shown. Fill gaps in the Table can add them.</p>
          )}
          {data.notFound.length > 0 && (
            <p>
              Could not place {[...new Set(data.notFound.map((e) => e.city))].join(', ')}. Writing the city as &ldquo;City, ST&rdquo; or &ldquo;City, Country&rdquo; helps.
            </p>
          )}
          {approximate.length > 0 && (
            <p>
              Placed by name only, as the biggest place called that: {approximate.map((p) => p.city).join(', ')}. Add a state or country to be sure.
            </p>
          )}
        </div>
      )}
    </div>
  );
};

const PlaceDossier: React.FC<{
  place: MapPlace;
  summary: PlaceSummary;
  editions: Record<string, LineupFacts>;
  onOpen: (id: string) => void;
  onZoom: () => void;
  onClose: () => void;
  onOpenTable: (q: string) => void;
}> = ({ place, summary, editions, onOpen, onZoom, onClose, onOpenTable }) => {
  const [pickedVenue, setPickedVenue] = useState<string>('');
  useEffect(() => setPickedVenue(''), [place.key]);

  const visibleEvents = useMemo(
    () =>
      pickedVenue
        ? place.events.filter((e) => e.venue?.trim().toLowerCase() === pickedVenue.toLowerCase())
        : place.events,
    [place.events, pickedVenue],
  );
  const yearSpan =
    summary.firstYear && summary.lastYear
      ? summary.firstYear === summary.lastYear
        ? String(summary.firstYear)
        : `${summary.firstYear}–${summary.lastYear}`
      : null;

  return (
    <section
      className="space-y-3 rounded-card border border-line-strong border-l-2 bg-surface-1 p-4"
      style={{ borderLeftColor: summary.tone === 'festival' ? 'var(--la-second)' : 'var(--la-accent-fill)' }}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-2.5">
            <h2 className="poster-head text-3xl leading-none text-text">{place.city}</h2>
            {yearSpan && <span className="font-mono text-xs tabular-nums text-text-muted">{yearSpan}</span>}
            {place.point.match === 'name' && (
              <span className="rounded-control bg-warn-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-warn">
                Placed by name
              </span>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums text-text-muted">
            <span className="rounded-control bg-surface-2 px-2 py-0.5 font-semibold text-text">
              {plural(place.events.length, 'show')}
            </span>
            {summary.concerts > 0 && (
              <span className="rounded-control bg-accent-tint px-2 py-0.5 text-accent">
                {plural(summary.concerts, 'concert')}
              </span>
            )}
            {summary.festivals > 0 && (
              <span className="rounded-control bg-surface-2 px-2 py-0.5 text-second">
                {plural(summary.festivals, 'festival')}
              </span>
            )}
            {summary.venues.length > 0 && (
              <span className="rounded-control bg-surface-2 px-2 py-0.5">{plural(summary.venues.length, 'venue')}</span>
            )}
            {summary.distinctActs > 0 && (
              <span className="rounded-control bg-surface-2 px-2 py-0.5">{plural(summary.distinctActs, 'act')} seen</span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={onZoom}
            className="inline-flex min-h-9 items-center gap-1 rounded-control border border-line bg-surface-2 px-2.5 font-mono text-[11px] text-text-muted hover:text-text"
          >
            <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
            Zoom in
          </button>
          <button
            type="button"
            onClick={() => onOpenTable(`city=${encodeURIComponent(place.city)}`)}
            className="inline-flex min-h-9 items-center gap-1 rounded-control border border-line bg-surface-2 px-2.5 font-mono text-[11px] text-text-muted hover:text-text"
          >
            <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
            Table
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close city dossier"
            className="flex h-9 w-9 items-center justify-center rounded-control text-text-muted hover:bg-surface-2 hover:text-text"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Clickable venue breakdown chips */}
      {summary.venues.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-line pt-2.5" role="group" aria-label="Filter city by venue">
          <button
            type="button"
            onClick={() => setPickedVenue('')}
            aria-pressed={pickedVenue === ''}
            className={`rounded-control px-2 py-1 font-mono text-[11px] transition-colors motion-reduce:transition-none ${
              pickedVenue === '' ? 'bg-accent-fill font-semibold text-on-accent' : 'bg-surface-2 text-text-muted hover:text-text'
            }`}
          >
            All venues ({place.events.length})
          </button>
          {summary.venues.slice(0, 10).map((v) => {
            const active = pickedVenue.toLowerCase() === v.name.toLowerCase();
            return (
              <button
                key={v.name}
                type="button"
                onClick={() => setPickedVenue(active ? '' : v.name)}
                aria-pressed={active}
                className={`rounded-control px-2 py-1 text-xs transition-colors motion-reduce:transition-none ${
                  active ? 'bg-accent-fill font-semibold text-on-accent' : 'bg-surface-2 text-text-muted hover:text-text'
                }`}
              >
                {v.name}{' '}
                <span className="font-mono text-[10px] tabular-nums opacity-80">· {v.count}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Event list */}
      <ul className="divide-y divide-line border-t border-line">
        {visibleEvents.map((e) => {
          const isFest = eventScale(e, e.editionId ? editions[e.editionId] : undefined).kind === 'festival';
          const group = formatGroupOf(e.editionFormat);
          return (
            <li key={e.id}>
              <button
                type="button"
                onClick={() => onOpen(e.id)}
                className="group flex min-h-11 w-full items-center justify-between gap-3 border-l-2 py-2 pl-3 pr-2 text-left transition-colors hover:bg-row-hover motion-reduce:transition-none sm:min-h-10"
                style={{ borderLeftColor: isFest ? 'var(--la-second)' : 'var(--la-accent-fill)' }}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="shrink-0"
                    style={{ color: group ? FORMAT_GROUP_COLOR[group] : isFest ? 'var(--la-second)' : 'var(--la-text-faint)' }}
                  >
                    <FormatPictograph group={group ?? 'unset'} size={14} />
                  </span>
                  <span className="min-w-0 truncate text-sm text-text group-hover:text-accent">
                    <span className="font-display text-[15px] font-semibold">
                      <EventTitle event={e} />
                    </span>
                    {e.venue && <span className="text-xs text-text-muted"> · {e.venue}</span>}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2 font-mono text-xs tabular-nums text-text-muted">
                  {e.seen.length > 0 && (
                    <span className="hidden rounded-control bg-surface-2 px-1.5 py-0.5 text-[10px] sm:inline">
                      {plural(e.seen.length, 'act')}
                    </span>
                  )}
                  <span>{whenLabel(e) ?? 'Date unknown'}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
};
