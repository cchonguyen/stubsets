import React, { useMemo, useState } from 'react';
import type { LoggedEvent } from '../services/lineupApi';
import {
  discoveryByYear,
  formatMixDetailed,
  habitTally,
  loyaltyDepth,
  settingMix,
  showRhythm,
  weatherTally,
  type FormatYearDetailed,
  type HabitBadgeId,
} from '../services/stats';
import { BADGE_LABELS, badgesFor } from '../services/badges';
import { FORMAT_GROUPS, type FormatGroup, type Setting } from '../shared/formats';
import type { MemberPortraitsResponse } from '../services/portraits';
import { ArtistAvatar } from './ui/ArtistAvatar';
import { PostIt } from './ui/PostIt';
import { Segmented } from './ui/Segmented';
import {
  CrowdPersonGlyph,
  FormatPictograph,
  HabitEmblem,
  SettingSceneSvg,
  WeatherPictograph,
  WeatherUnitGlyph,
  type WeatherKind,
} from './patterns/PatternIcons';

interface PatternsViewProps {
  past: LoggedEvent[];
  today: string;
  portraits?: Partial<MemberPortraitsResponse> | null;
  onOpenTable: (query: string) => void;
}

const card = 'rounded-card border border-line bg-surface-1 p-4 sm:p-5';
const sectionTitle = 'poster-head text-2xl text-text';
const kicker = 'font-mono text-[11px] font-semibold uppercase tracking-wider text-text-muted';
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const pct = (r: number) => `${Math.round(r * 100)}%`;

const NOTE_TILTS = [-1.25, 1, -0.75, 1.25] as const;
const NOTE_TONES = ['paper', 'second', 'accent', 'paper'] as const;

// Semantic chart colours that maintain contrast across dark/light themes and all 5 accents.
const GROUP_COLOR: Record<FormatGroup, string> = {
  shows: 'var(--la-accent-fill)',
  nightlife: 'var(--la-second)',
  outdoor: 'var(--la-good)',
  special: 'var(--la-warn)',
};

const GROUP_SHORT: Record<FormatGroup, string> = {
  shows: 'Stage',
  nightlife: 'Club',
  outdoor: 'Open-air',
  special: 'Special',
};

const GROUP_LABEL = Object.fromEntries(FORMAT_GROUPS.map((g) => [g.key, g.label])) as Record<FormatGroup, string>;

const EXACT_PALETTE = [
  'var(--la-accent-fill)',
  'var(--la-second)',
  'var(--la-good)',
  'var(--la-warn)',
  '#38bdf8',
];

const SETTING_COLOR: Record<Setting, string> = {
  indoor: 'var(--la-accent-fill)',
  outdoor: 'var(--la-good)',
  rooftop: 'var(--la-warn)',
  water: '#38bdf8',
};

const WEATHER_META: ReadonlyArray<{ id: WeatherKind; label: string; sub: string; color: string }> = [
  { id: 'rain', label: 'Rainy', sub: 'Wet sets', color: '#38bdf8' },
  { id: 'hot', label: 'Hot', sub: '95°F or more', color: 'var(--la-warn)' },
  { id: 'cold', label: 'Cold', sub: '45°F or less', color: 'var(--la-second)' },
];

const HABIT_DESC: Record<HabitBadgeId, string> = {
  weeknight: 'Mon–Thu starts',
  marathon: '5+ acts in one show',
  back_to_back: 'Consecutive days out',
  b2b: 'Saw a back-to-back set',
  tour_multi_stop: '2+ stops on a tour',
  reunion: 'Act back after 5+ yrs',
  special_set: 'Special billed set type',
  residency: '3+× same act & venue in 6 mo',
  sunrise: '4–8 AM source set time',
};

const RECENT_LIMIT = 6;
const MAX_WEATHER_GLYPHS = 20;

function aggregateGroups(row: FormatYearDetailed) {
  const map = new Map<FormatGroup, { group: FormatGroup; count: number; items: FormatYearDetailed['formats'] }>();
  for (const f of row.formats) {
    const cur = map.get(f.group) ?? { group: f.group, count: 0, items: [] };
    cur.count += f.count;
    cur.items.push(f);
    map.set(f.group, cur);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.group.localeCompare(b.group));
}

function topExactLabels(rows: FormatYearDetailed[]): string[] {
  const totals = new Map<string, number>();
  for (const r of rows) {
    for (const f of r.formats) totals.set(f.label, (totals.get(f.label) ?? 0) + f.count);
  }
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([label]) => label);
}

// Auto-scale icon-unit pictographs so 100+ show years remain tidy while typical years show 1 icon = 1 show.
function pictographUnitScale(rows: FormatYearDetailed[]): number {
  const maxYear = Math.max(0, ...rows.map((r) => r.formats.reduce((s, f) => s + f.count, 0) + r.unset));
  if (maxYear <= 28) return 1;
  if (maxYear <= 56) return 2;
  return 5;
}

export const PatternsView: React.FC<PatternsViewProps> = ({ past, today, portraits, onOpenTable }) => {
  const badges = useMemo(() => badgesFor(past, { today }), [past, today]);
  const allDiscovery = useMemo(() => discoveryByYear(past), [past]);
  const allFormats = useMemo(
    () => formatMixDetailed(past).filter((y) => y.formats.length > 0).reverse(),
    [past],
  );
  const loyal = useMemo(() => loyaltyDepth(past), [past]);
  const settings = useMemo(() => settingMix(past), [past]);
  const weather = useMemo(() => weatherTally(past, badges), [past, badges]);
  const rhythm = useMemo(() => showRhythm(past), [past]);
  const habits = useMemo(() => habitTally(past, badges), [past, badges]);

  // Interactive controls
  const [discWindow, setDiscWindow] = useState<'recent' | 'all'>('recent');
  const [hoveredYear, setHoveredYear] = useState<number | null>(null);
  const [fmtVisual, setFmtVisual] = useState<'pictograph' | 'bars'>('pictograph');
  const [fmtBarMode, setFmtBarMode] = useState<'group' | 'exact'>('group');
  const [fmtWindow, setFmtWindow] = useState<'recent' | 'all'>('recent');
  const [inspectedGroup, setInspectedGroup] = useState<{ year: number; group: FormatGroup } | null>(null);
  const [loyaltyVisual, setLoyaltyVisual] = useState<'crowd' | 'bars'>('crowd');
  const [seasonVisual, setSeasonVisual] = useState<'wheel' | 'strip'>('wheel');

  const peakMonthIdx = useMemo(() => {
    let best = 0;
    for (let i = 1; i < rhythm.months.length; i++) {
      if (rhythm.months[i].count > rhythm.months[best].count) best = i;
    }
    return best;
  }, [rhythm.months]);
  const [hoveredMonth, setHoveredMonth] = useState<number | null>(null);
  const activeMonthIdx = hoveredMonth ?? peakMonthIdx;

  const hasAny =
    allDiscovery.length > 0 ||
    allFormats.length > 0 ||
    settings.withSetting > 0 ||
    loyal.acts > 0 ||
    weather.withWeather > 0 ||
    rhythm.showDays > 0 ||
    rhythm.monthEvents > 0 ||
    habits.items.length > 0;

  if (!hasAny) {
    return (
      <p className="rounded-card border border-dashed border-line p-6 text-center text-sm text-text-muted">
        Add dates, seen acts, or Formats to your shows to unlock Patterns.
      </p>
    );
  }

  // ---- Top Post-It headline strip (omits tiles without backing data; never guesses) ----
  const latestDisc = allDiscovery[allDiscovery.length - 1];
  const peakWeekday = rhythm.showDays > 0 ? [...rhythm.weekdays].sort((a, b) => b.count - a.count)[0] : null;
  const maxWeekday = Math.max(1, ...rhythm.weekdays.map((w) => w.count));

  type HighlightTile = {
    id: string;
    label: string;
    value: string;
    sub: string;
    onClick?: () => void;
    glyph?: React.ReactNode;
  };
  const highlights: HighlightTile[] = [];
  if (latestDisc) {
    const miniR = 14;
    const miniC = 2 * Math.PI * miniR;
    highlights.push({
      id: 'discovery',
      label: `New in ${latestDisc.year}`,
      value: pct(latestDisc.rate),
      sub: `${latestDisc.newActs} of ${plural(latestDisc.acts, 'act')}`,
      onClick: () => onOpenTable(`from=${latestDisc.year}&to=${latestDisc.year}`),
      glyph: (
        <svg viewBox="0 0 36 36" className="h-10 w-10 shrink-0 -rotate-90" aria-hidden="true">
          <circle cx="18" cy="18" r={miniR} fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="4" />
          <circle
            cx="18"
            cy="18"
            r={miniR}
            fill="none"
            stroke="currentColor"
            strokeWidth="4"
            strokeDasharray={`${(latestDisc.rate * miniC).toFixed(1)} ${miniC.toFixed(1)}`}
          />
        </svg>
      ),
    });
  }
  if (loyal.acts > 0) {
    const litDots = Math.min(9, Math.round((loyal.returned / loyal.acts) * 9));
    highlights.push({
      id: 'repeat',
      label: 'Repeat acts',
      value: loyal.returned.toLocaleString(),
      sub: `${pct(loyal.returned / loyal.acts)} of ${loyal.acts} seen`,
      glyph: (
        <div className="grid w-9 shrink-0 grid-cols-3 gap-0.5" aria-hidden="true">
          {Array.from({ length: 9 }).map((_, idx) => (
            <span
              key={idx}
              className="h-2.5 w-2.5 rounded-full"
              style={{ background: 'currentColor', opacity: idx < litDots ? 0.9 : 0.2 }}
            />
          ))}
        </div>
      ),
    });
  }
  if (loyal.longest) {
    const longest = loyal.longest;
    highlights.push({
      id: 'longest',
      label: 'Followed longest',
      value: `${longest.years} ${longest.years === 1 ? 'yr' : 'yrs'}`,
      sub: longest.name,
      onClick: () => onOpenTable(`artist=${encodeURIComponent(longest.key)}`),
    });
  }
  if (peakWeekday && peakWeekday.count > 0) {
    highlights.push({
      id: 'peak-day',
      label: 'Peak day',
      value: peakWeekday.label,
      sub: `${pct(peakWeekday.count / rhythm.showDays)} of show days`,
      glyph: (
        <div className="flex h-9 shrink-0 items-end gap-0.5" aria-hidden="true">
          {rhythm.weekdays.map((w) => (
            <span
              key={w.label}
              className="w-1"
              style={{
                height: `${Math.max(15, (w.count / maxWeekday) * 100)}%`,
                background: 'currentColor',
                opacity: w.label === peakWeekday.label ? 0.95 : 0.25,
              }}
            />
          ))}
        </div>
      ),
    });
  }

  // ---- Discovery SVG math ----
  const discRows = discWindow === 'recent' ? allDiscovery.slice(-RECENT_LIMIT) : allDiscovery;
  const selDisc = discRows.find((d) => d.year === hoveredYear) ?? discRows[discRows.length - 1];
  const svgW = 560;
  const svgH = 195;
  const padL = 38;
  const padR = 16;
  const padT = 18;
  const padB = 30;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const maxDiscActs = Math.max(1, ...discRows.map((d) => d.acts));
  const xAt = (i: number) => padL + (i + 0.5) * (plotW / Math.max(1, discRows.length));
  const yRate = (r: number) => padT + (1 - r) * plotH;
  const linePts = discRows.map((d, i) => `${xAt(i).toFixed(1)},${yRate(d.rate).toFixed(1)}`).join(' ');

  // ---- Format Mix math ----
  const fmtRows = fmtWindow === 'recent' ? allFormats.slice(0, RECENT_LIMIT) : allFormats;
  const iconScale = pictographUnitScale(fmtRows);
  const top5Exact = topExactLabels(fmtRows);
  const inspectedRow = inspectedGroup ? fmtRows.find((r) => r.year === inspectedGroup.year) : null;
  const inspectedItems =
    inspectedGroup && inspectedRow ? inspectedRow.formats.filter((f) => f.group === inspectedGroup.group) : [];

  // ---- Loyalty Crowd Pictograph math ----
  const loyaltyTiers = [
    { key: '5+', label: '5+ regulars', count: loyal.tiers.fivePlus, color: 'var(--la-accent-fill)' },
    { key: '3-4', label: '3–4× times', count: loyal.tiers.threeToFour, color: 'var(--la-second)' },
    { key: '2', label: '2× times', count: loyal.tiers.twice, color: 'var(--la-good)' },
    { key: '1', label: 'Seen once', count: loyal.tiers.once, color: 'var(--la-line-strong)' },
  ];
  const crowdSlots: Array<{ label: string; count: number; color: string }> = [];
  if (loyal.acts > 0) {
    if (loyal.acts <= 50) {
      for (const tier of loyaltyTiers) {
        for (let i = 0; i < tier.count; i++) crowdSlots.push(tier);
      }
    } else {
      const scaled = loyaltyTiers.map((t) => ({ ...t, n: Math.round((t.count / loyal.acts) * 50) }));
      const diff = 50 - scaled.reduce((a, b) => a + b.n, 0);
      const largest = scaled.reduce((best, cur) => (cur.count > best.count ? cur : best), scaled[0]);
      largest.n = Math.max(0, largest.n + diff);
      for (const tier of scaled) {
        for (let i = 0; i < tier.n; i++) crowdSlots.push(tier);
      }
    }
  }

  // ---- Polar Rose 12-Month Season Wheel math ----
  const maxMonthCount = Math.max(1, ...rhythm.months.map((m) => m.count));
  const activeMonth = rhythm.months[activeMonthIdx] ?? rhythm.months[0];

  const hasRow1 = allDiscovery.length > 0 || allFormats.length > 0;
  const hasRow2 = loyal.acts > 0 || weather.withWeather > 0 || rhythm.showDays > 0 || rhythm.monthEvents > 0;

  return (
    <div className="space-y-6">
      {/* 1. Tilted Post-It Headline Strip */}
      {highlights.length > 0 && (
        <section aria-label="Pattern highlights" className="space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-text-muted">At a glance</h2>
          <dl className="grid grid-cols-2 gap-4 pt-2 sm:grid-cols-4">
            {highlights.map((tile, i) => (
              <PostIt
                key={tile.id}
                tilt={NOTE_TILTS[i % NOTE_TILTS.length]}
                tone={NOTE_TONES[i % NOTE_TONES.length]}
                delay={i * 0.05}
                onClick={tile.onClick}
                className="flex h-full items-center justify-between gap-2 !p-4"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <dt className="font-mono text-[11px] font-semibold uppercase tracking-wide">{tile.label}</dt>
                  <dd className="poster-head text-3xl leading-none tabular-nums sm:text-4xl">{tile.value}</dd>
                  <dd className="truncate text-xs opacity-75">{tile.sub}</dd>
                </div>
                {tile.glyph}
              </PostIt>
            ))}
          </dl>
        </section>
      )}

      {/* 2. Row 1: Discovery VU-Equalizer + Format Pictograph Passport */}
      {hasRow1 && (
        <div className={`grid gap-4 ${allDiscovery.length > 0 && allFormats.length > 0 ? 'lg:grid-cols-12' : ''}`}>
          {allDiscovery.length > 0 && selDisc && (
            <section className={`${card} space-y-3 ${allFormats.length > 0 ? 'lg:col-span-7' : ''}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className={kicker}>Discovery equalizer</p>
                  <h2 className={sectionTitle}>New to you</h2>
                </div>
                {allDiscovery.length > RECENT_LIMIT && (
                  <Segmented
                    label="Discovery years"
                    compact
                    value={discWindow}
                    onChange={setDiscWindow}
                    options={[
                      { value: 'recent', label: `Last ${RECENT_LIMIT} yrs` },
                      { value: 'all', label: `All (${allDiscovery.length})` },
                    ]}
                  />
                )}
              </div>

              {/* Interactive readout bar with 10-dot pictograph */}
              <div className="flex flex-wrap items-center justify-between gap-2 border border-line bg-surface-2 px-3 py-2 font-mono text-xs tabular-nums">
                <div className="flex flex-wrap items-center gap-2.5">
                  <strong className="text-accent">
                    {selDisc.year}: {pct(selDisc.rate)} new
                  </strong>
                  <span className="inline-flex items-center gap-1" aria-hidden="true">
                    {Array.from({ length: 10 }).map((_, idx) => (
                      <span
                        key={idx}
                        className="h-2 w-2 rounded-full"
                        style={{
                          background: idx < Math.round(selDisc.rate * 10) ? 'var(--la-accent-fill)' : 'var(--la-line-strong)',
                        }}
                      />
                    ))}
                  </span>
                  <span className="text-text-muted">
                    {selDisc.newActs} new · {selDisc.acts - selDisc.newActs} repeat
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenTable(`from=${selDisc.year}&to=${selDisc.year}`)}
                  className="text-accent hover:underline"
                >
                  Open {selDisc.year} →
                </button>
              </div>

              {/* VU-Meter Equalizer Bricks + Discovery % Trend Curve */}
              <div className="w-full overflow-x-auto">
                <svg
                  viewBox={`0 0 ${svgW} ${svgH}`}
                  className="h-auto w-full min-w-[340px]"
                  role="img"
                  aria-label="Discovery rate and act volume by year"
                >
                  {[0, 0.5, 1].map((g) => {
                    const y = yRate(g);
                    return (
                      <g key={g}>
                        <line x1={padL} x2={svgW - padR} y1={y} y2={y} stroke="var(--la-line)" strokeDasharray="3 3" />
                        <text
                          x={padL - 6}
                          y={y + 4}
                          textAnchor="end"
                          fontSize="11"
                          fill="var(--la-text-faint)"
                          fontFamily="var(--font-mono)"
                        >
                          {Math.round(g * 100)}%
                        </text>
                      </g>
                    );
                  })}

                  {discRows.map((d, i) => {
                    const cx = xAt(i);
                    const bw = Math.min(34, (plotW / Math.max(1, discRows.length)) * 0.54);
                    const brickH = 6;
                    const brickGap = 2.5;
                    const maxBricks = Math.floor(plotH / (brickH + brickGap));
                    const totalBricks = Math.max(1, Math.round((d.acts / maxDiscActs) * maxBricks));
                    const newBricks = Math.round(totalBricks * d.rate);
                    const isSel = d.year === selDisc.year;

                    return (
                      <g
                        key={d.year}
                        className="cursor-pointer focus:outline-none"
                        tabIndex={0}
                        role="button"
                        aria-label={`${d.year}: ${pct(d.rate)} new (${d.newActs} of ${plural(d.acts, 'act')})`}
                        onMouseEnter={() => setHoveredYear(d.year)}
                        onFocus={() => setHoveredYear(d.year)}
                        onClick={() => onOpenTable(`from=${d.year}&to=${d.year}`)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onOpenTable(`from=${d.year}&to=${d.year}`);
                          }
                        }}
                      >
                        <rect x={cx - bw / 2 - 4} y={padT} width={bw + 8} height={plotH} fill="transparent" />
                        {Array.from({ length: totalBricks }).map((_, b) => {
                          const by = padT + plotH - (b + 1) * (brickH + brickGap);
                          const isNew = b < newBricks;
                          return (
                            <rect
                              key={b}
                              x={cx - bw / 2}
                              y={by}
                              width={bw}
                              height={brickH}
                              rx="1"
                              fill={isNew ? 'var(--la-accent-fill)' : 'var(--la-text-faint)'}
                              fillOpacity={isNew ? (isSel ? 0.55 : 0.3) : isSel ? 0.38 : 0.18}
                            />
                          );
                        })}
                      </g>
                    );
                  })}

                  {discRows.length > 1 && (
                    <polyline
                      points={linePts}
                      fill="none"
                      stroke="var(--la-accent-fill)"
                      strokeWidth="2.5"
                      pointerEvents="none"
                    />
                  )}

                  {discRows.map((d, i) => {
                    const cx = xAt(i);
                    const cy = yRate(d.rate);
                    const isSel = d.year === selDisc.year;
                    return (
                      <g key={`node-${d.year}`}>
                        <circle
                          cx={cx}
                          cy={cy}
                          r={isSel ? 6 : 4.5}
                          fill="var(--la-surface-1)"
                          stroke="var(--la-accent-fill)"
                          strokeWidth="2.5"
                          className="cursor-pointer"
                          onMouseEnter={() => setHoveredYear(d.year)}
                          onClick={() => onOpenTable(`from=${d.year}&to=${d.year}`)}
                        />
                        <text
                          x={cx}
                          y={svgH - 8}
                          textAnchor="middle"
                          fontSize="11"
                          fontFamily="var(--font-mono)"
                          fill={isSel ? 'var(--la-text)' : 'var(--la-text-muted)'}
                          fontWeight={isSel ? 700 : 400}
                        >
                          {discRows.length > 7 ? `'${String(d.year).slice(2)}` : d.year}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-1.5 w-3 bg-accent-fill" />
                    New acts (bricks + % line)
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-1.5 w-3 bg-line-strong" />
                    Returning acts
                  </span>
                </div>
                <span className="font-mono text-[11px] text-text-faint">Height = total acts · Tap year to filter</span>
              </div>
            </section>
          )}

          {/* Format Mix: Show Passport Pictograph Matrix + Stacked Bars mode */}
          {allFormats.length > 0 && (
            <section className={`${card} space-y-3.5 ${allDiscovery.length > 0 ? 'lg:col-span-5' : ''}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className={kicker}>Show passport</p>
                  <h2 className={sectionTitle}>Format mix</h2>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Segmented
                    label="Format chart style"
                    compact
                    value={fmtVisual}
                    onChange={(next) => {
                      setFmtVisual(next);
                      setInspectedGroup(null);
                    }}
                    options={[
                      { value: 'pictograph', label: 'Pictograph' },
                      { value: 'bars', label: 'Bars' },
                    ]}
                  />
                  {allFormats.length > RECENT_LIMIT && (
                    <button
                      type="button"
                      onClick={() => {
                        setFmtWindow((w) => (w === 'recent' ? 'all' : 'recent'));
                        setInspectedGroup(null);
                      }}
                      className="min-h-8 rounded-control border border-line bg-surface-2 px-2 py-1 font-mono text-xs text-text-muted hover:text-text"
                    >
                      {fmtWindow === 'recent' ? `All (${allFormats.length})` : `Last ${RECENT_LIMIT}`}
                    </button>
                  )}
                </div>
              </div>

              {fmtVisual === 'bars' && (
                <div className="flex items-center justify-between gap-2">
                  <Segmented
                    label="Format grouping"
                    compact
                    value={fmtBarMode}
                    onChange={(next) => {
                      setFmtBarMode(next);
                      setInspectedGroup(null);
                    }}
                    options={[
                      { value: 'group', label: '4 Groups' },
                      { value: 'exact', label: 'Exact' },
                    ]}
                  />
                  <span className="font-mono text-[11px] text-text-faint">Hatched = not set</span>
                </div>
              )}

              {/* Legend */}
              <div className="flex flex-wrap gap-x-3 gap-y-1.5 text-xs text-text-muted">
                {fmtVisual === 'pictograph' || fmtBarMode === 'group' ? (
                  <>
                    {FORMAT_GROUPS.map((g) => (
                      <span key={g.key} className="inline-flex items-center gap-1">
                        <span style={{ color: GROUP_COLOR[g.key] }}>
                          <FormatPictograph group={g.key} size={13} />
                        </span>
                        {GROUP_SHORT[g.key]}
                      </span>
                    ))}
                    <span className="inline-flex items-center gap-1">
                      <FormatPictograph group="unset" size={13} />
                      Not set
                    </span>
                  </>
                ) : (
                  <>
                    {top5Exact.map((lbl, idx) => (
                      <span key={lbl} className="inline-flex items-center gap-1">
                        <span className="inline-block h-2.5 w-2.5" style={{ background: EXACT_PALETTE[idx] }} />
                        {lbl}
                      </span>
                    ))}
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block h-2.5 w-2.5 bg-line-strong" />
                      Other
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="hatch inline-block h-2.5 w-2.5 border border-line" />
                      Not set
                    </span>
                  </>
                )}
              </div>

              {fmtVisual === 'pictograph' ? (
                <>
                  <div className="space-y-3 pt-0.5">
                    {fmtRows.map((y) => {
                      const total = y.formats.reduce((s, f) => s + f.count, 0) + y.unset;
                      const icons: Array<{ group: FormatGroup | 'unset'; key: string; label: string; color: string }> = [];
                      for (const f of y.formats) {
                        const nIcons = iconScale === 1 ? f.count : Math.max(1, Math.round(f.count / iconScale));
                        for (let c = 0; c < nIcons; c++) {
                          icons.push({
                            group: f.group,
                            key: f.key,
                            label: `${f.label} (${f.count})`,
                            color: GROUP_COLOR[f.group],
                          });
                        }
                      }
                      if (y.unset > 0) {
                        const nUnset = iconScale === 1 ? y.unset : Math.max(1, Math.round(y.unset / iconScale));
                        for (let c = 0; c < nUnset; c++) {
                          icons.push({
                            group: 'unset',
                            key: '',
                            label: `Not set (${y.unset})`,
                            color: 'var(--la-text-faint)',
                          });
                        }
                      }
                      return (
                        <div key={y.year} className="flex items-start gap-2.5">
                          <button
                            type="button"
                            onClick={() => onOpenTable(`from=${y.year}&to=${y.year}`)}
                            className="w-10 shrink-0 pt-0.5 text-left font-mono text-xs font-bold tabular-nums text-text hover:text-accent"
                          >
                            {y.year}
                          </button>
                          <div className="flex flex-1 flex-wrap gap-1">
                            {icons.map((ic, idx) => (
                              <button
                                key={`${y.year}-${idx}`}
                                type="button"
                                onClick={() =>
                                  onOpenTable(
                                    ic.key
                                      ? `from=${y.year}&to=${y.year}&format=${encodeURIComponent(ic.key)}`
                                      : `from=${y.year}&to=${y.year}`,
                                  )
                                }
                                title={`${y.year} · ${ic.label}`}
                                aria-label={`${y.year}: ${ic.label}`}
                                style={{ color: ic.color }}
                                className="p-0.5 transition-transform duration-150 hover:scale-125 motion-reduce:transform-none"
                              >
                                <FormatPictograph group={ic.group} size={14} />
                              </button>
                            ))}
                          </div>
                          <span className="shrink-0 pt-0.5 font-mono text-xs tabular-nums text-text-muted">{total}</span>
                        </div>
                      );
                    })}
                  </div>
                  <p className="font-mono text-[11px] text-text-faint">
                    {iconScale === 1 ? '1 icon = 1 show' : `1 icon ≈ ${iconScale} shows`} · Tap any icon to filter Table.
                  </p>
                </>
              ) : (
                <div className="space-y-2.5 pt-0.5">
                  {fmtRows.map((y) => {
                    const groups = aggregateGroups(y);
                    const total = y.formats.reduce((s, f) => s + f.count, 0) + y.unset;
                    const segs =
                      fmtBarMode === 'group'
                        ? groups.map((g) => ({
                            key: g.group,
                            label: GROUP_LABEL[g.group],
                            count: g.count,
                            color: GROUP_COLOR[g.group],
                            onClick: () =>
                              setInspectedGroup((cur) =>
                                cur && cur.year === y.year && cur.group === g.group ? null : { year: y.year, group: g.group },
                              ),
                          }))
                        : (() => {
                            const out: Array<{ key: string; label: string; count: number; color: string; onClick: () => void }> = [];
                            let otherCount = 0;
                            for (const f of y.formats) {
                              const idx = top5Exact.indexOf(f.label);
                              if (idx >= 0) {
                                out.push({
                                  key: f.key,
                                  label: f.label,
                                  count: f.count,
                                  color: EXACT_PALETTE[idx],
                                  onClick: () => onOpenTable(`from=${y.year}&to=${y.year}&format=${encodeURIComponent(f.key)}`),
                                });
                              } else {
                                otherCount += f.count;
                              }
                            }
                            if (otherCount > 0) {
                              out.push({
                                key: 'other',
                                label: 'Other formats',
                                count: otherCount,
                                color: 'var(--la-line-strong)',
                                onClick: () => onOpenTable(`from=${y.year}&to=${y.year}`),
                              });
                            }
                            return out;
                          })();

                    return (
                      <div key={y.year} className="space-y-1">
                        <div className="flex justify-between font-mono text-xs tabular-nums">
                          <span className="font-semibold text-text">{y.year}</span>
                          <span className="text-text-muted">
                            {segs[0]?.label ?? 'Not set'} · {total}
                          </span>
                        </div>
                        <div className="flex h-4 w-full overflow-hidden border border-line bg-surface-2">
                          {segs.map((s) => (
                            <button
                              key={s.key}
                              type="button"
                              onClick={s.onClick}
                              title={`${y.year} · ${s.label}: ${s.count}`}
                              aria-label={`${y.year} ${s.label}: ${s.count}`}
                              className="h-full transition-[filter] hover:brightness-125"
                              style={{ width: `${(s.count / total) * 100}%`, background: s.color }}
                            />
                          ))}
                          {y.unset > 0 && (
                            <button
                              type="button"
                              onClick={() => onOpenTable(`from=${y.year}&to=${y.year}`)}
                              title={`${y.year} · ${y.unset} not set`}
                              aria-label={`${y.year}: ${y.unset} not set`}
                              className="hatch h-full border-l border-line text-text-muted"
                              style={{ width: `${(y.unset / total) * 100}%` }}
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {inspectedGroup && inspectedItems.length > 0 && (
                    <div className="space-y-1.5 border border-line-strong bg-surface-2 p-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-text">
                          {inspectedGroup.year} · {GROUP_LABEL[inspectedGroup.group]}
                        </span>
                        <button
                          type="button"
                          onClick={() => setInspectedGroup(null)}
                          className="text-text-muted hover:text-text"
                        >
                          Close ×
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {inspectedItems.map((f) => (
                          <button
                            key={f.key}
                            type="button"
                            onClick={() =>
                              onOpenTable(`from=${inspectedGroup.year}&to=${inspectedGroup.year}&format=${encodeURIComponent(f.key)}`)
                            }
                            className="rounded-control border border-line bg-surface-1 px-2 py-1 text-text hover:border-line-strong"
                          >
                            {f.label} <span className="font-mono text-text-muted">({f.count})</span> →
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* 3. Illustrated Setting Scenes Strip */}
      {settings.withSetting > 0 && (
        <section className={`${card} space-y-3`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <p className={kicker}>Where the stage was</p>
              <h2 className={sectionTitle}>Setting split</h2>
            </div>
            <span className="font-mono text-xs tabular-nums text-text-muted">
              {plural(settings.withSetting, 'show')} with known setting
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {settings.items.map((s) => {
              const share = s.count / settings.withSetting;
              const color = SETTING_COLOR[s.key];
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => onOpenTable(`setting=${encodeURIComponent(s.key)}`)}
                  className="group relative overflow-hidden rounded-card border border-line bg-surface-2 p-3.5 text-left transition-colors hover:border-line-strong"
                >
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 bottom-0 opacity-15"
                    style={{ height: `${Math.max(10, Math.round(share * 100))}%`, background: color }}
                  />
                  <div className="relative flex items-start justify-between gap-2">
                    <span style={{ color }}>
                      <SettingSceneSvg setting={s.key} />
                    </span>
                    <span className="poster-head text-2xl tabular-nums text-text">{pct(share)}</span>
                  </div>
                  <div className="relative mt-2 flex items-baseline justify-between gap-1">
                    <span className="text-sm font-semibold text-text group-hover:text-accent">{s.label}</span>
                    <span className="font-mono text-xs tabular-nums text-text-muted">{plural(s.count, 'show')}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* 4. Row 3: Loyalty Crowd + Weather Arc Gauges + Calendar Rhythm Wheel */}
      {hasRow2 && (
        <div className="grid gap-4 lg:grid-cols-3">
          {/* Loyalty: Crowd Pictograph + Metro-Line Artist Timeline */}
          {loyal.acts > 0 && (
            <section className={`${card} flex flex-col justify-between space-y-4`}>
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className={kicker}>Artist crowd</p>
                    <h2 className={sectionTitle}>Loyalty</h2>
                  </div>
                  <Segmented
                    label="Loyalty chart style"
                    compact
                    value={loyaltyVisual}
                    onChange={setLoyaltyVisual}
                    options={[
                      { value: 'crowd', label: 'Crowd' },
                      { value: 'bars', label: 'Bars' },
                    ]}
                  />
                </div>

                {loyaltyVisual === 'crowd' ? (
                  <div className="space-y-2.5 border border-line bg-surface-2 p-3">
                    <div
                      className="grid grid-cols-10 gap-1"
                      role="img"
                      aria-label={`Went back to ${loyal.returned} of ${plural(loyal.acts, 'act')}`}
                    >
                      {crowdSlots.map((slot, idx) => (
                        <CrowdPersonGlyph
                          key={idx}
                          color={slot.color}
                          title={`${slot.label}: ${plural(slot.count, 'act')}`}
                        />
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-line pt-2 text-xs text-text-muted">
                      {loyaltyTiers
                        .filter((t) => t.count > 0)
                        .map((t) => (
                          <span key={t.key} className="inline-flex items-center gap-1">
                            <span className="inline-block h-2 w-2 rounded-full" style={{ background: t.color }} />
                            {t.label} <strong className="font-mono tabular-nums text-text">{t.count}</strong>
                          </span>
                        ))}
                    </div>
                    <p className="font-mono text-[11px] text-text-faint">
                      {loyal.acts <= 50
                        ? `1 figure = 1 act (${loyal.acts} total)`
                        : `50 figures scaled to ${loyal.acts} distinct acts`}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {loyaltyTiers.map((t) => {
                      const share = t.count / loyal.acts;
                      return (
                        <div key={t.key} className="space-y-1">
                          <div className="flex justify-between text-xs">
                            <span className="text-text">{t.label}</span>
                            <span className="font-mono tabular-nums text-text-muted">
                              {t.count} ({pct(share)})
                            </span>
                          </div>
                          <div className="h-2 bg-surface-2">
                            <div
                              className="h-full"
                              style={{ width: `${t.count > 0 ? Math.max(4, Math.round(share * 100)) : 0}%`, background: t.color }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {loyal.longest && (
                <button
                  type="button"
                  onClick={() => onOpenTable(`artist=${encodeURIComponent(loyal.longest!.key)}`)}
                  className="group w-full space-y-2.5 border border-line bg-surface-2 p-3 text-left transition-colors hover:border-line-strong"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <ArtistAvatar
                        name={loyal.longest.name}
                        artistKey={loyal.longest.key}
                        portraits={portraits}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <p className="font-mono text-[11px] uppercase text-text-muted">Followed longest</p>
                        <p className="truncate text-sm font-semibold text-text group-hover:text-accent">
                          {loyal.longest.name}
                        </p>
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-xs font-bold tabular-nums text-text">
                      {plural(loyal.longest.years, 'yr')}
                    </span>
                  </div>

                  {/* Subway / tour-route dot timeline */}
                  {(() => {
                    const L = loyal.longest!;
                    const span: number[] = [];
                    for (let y = L.from; y <= L.to; y++) span.push(y);
                    const seenSet = new Set(L.seenYears);
                    return (
                      <svg
                        viewBox="0 0 240 24"
                        className="h-6 w-full"
                        role="img"
                        aria-label={`${L.name} seen from ${L.from} to ${L.to}`}
                      >
                        <line x1="12" y1="12" x2="228" y2="12" stroke="var(--la-line-strong)" strokeWidth="2" />
                        {span.map((yr, idx) => {
                          const x = span.length === 1 ? 120 : 12 + (idx / (span.length - 1)) * 216;
                          const hit = seenSet.has(yr);
                          return (
                            <circle
                              key={yr}
                              cx={x}
                              cy="12"
                              r={hit ? 5 : 3.2}
                              fill={hit ? 'var(--la-accent-fill)' : 'var(--la-surface-2)'}
                              stroke={hit ? 'var(--la-accent-fill)' : 'var(--la-text-faint)'}
                              strokeWidth="1.8"
                            >
                              <title>{yr}{hit ? ' · Seen' : ' · Not seen'}</title>
                            </circle>
                          );
                        })}
                      </svg>
                    );
                  })()}

                  <div className="flex justify-between font-mono text-[11px] tabular-nums text-text-muted">
                    <span>{loyal.longest.from}</span>
                    <span>{plural(loyal.longest.times, 'show')} · filled = seen</span>
                    <span>{loyal.longest.to}</span>
                  </div>
                </button>
              )}
            </section>
          )}

          {/* Weather: Circular Arc Gauges + Raindrop/Sun/Snowflake Pictograph Counters */}
          {weather.withWeather > 0 && (
            <section className={`${card} flex flex-col justify-between space-y-4`}>
              <div className="space-y-4">
                <div className="flex items-baseline justify-between gap-2">
                  <div>
                    <p className={kicker}>Sky &amp; temp</p>
                    <h2 className={sectionTitle}>Weather</h2>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-text-muted">
                    {weather.withWeather} tracked
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {WEATHER_META.map((w) => {
                    const count = weather[w.id];
                    const share = count / weather.withWeather;
                    const r = 30;
                    const circ = 2 * Math.PI * r;
                    const dash = count > 0 ? Math.max(0.05, share) * circ : 0;
                    return (
                      <button
                        key={w.id}
                        type="button"
                        onClick={() => onOpenTable(`badge=${w.id}`)}
                        className="group flex flex-col items-center gap-1.5 border border-line bg-surface-2 p-2.5 transition-colors hover:border-line-strong"
                      >
                        <div className="relative flex h-16 w-16 items-center justify-center">
                          <svg viewBox="0 0 76 76" className="h-16 w-16 -rotate-90" aria-hidden="true">
                            <circle cx="38" cy="38" r={r} fill="none" stroke="var(--la-line)" strokeWidth="5" />
                            {dash > 0 && (
                              <circle
                                cx="38"
                                cy="38"
                                r={r}
                                fill="none"
                                stroke={w.color}
                                strokeWidth="5"
                                strokeDasharray={`${dash.toFixed(1)} ${circ.toFixed(1)}`}
                                strokeLinecap="round"
                              />
                            )}
                          </svg>
                          <span className="absolute" style={{ color: w.color }}>
                            <WeatherPictograph kind={w.id} size={22} />
                          </span>
                        </div>
                        <span className="poster-head text-2xl leading-none tabular-nums text-text">{count}</span>
                        <span className="font-mono text-xs font-semibold text-text group-hover:text-accent">{w.label}</span>
                        <span className="text-center font-mono text-[10px] text-text-muted">{w.sub}</span>
                      </button>
                    );
                  })}
                </div>

                {/* 1 symbol = 1 show counter rows */}
                <div className="space-y-2 border border-line bg-surface-2 p-3">
                  {WEATHER_META.map((w) => {
                    const count = weather[w.id];
                    const shown = Math.min(count, MAX_WEATHER_GLYPHS);
                    const extra = count - shown;
                    return (
                      <div key={w.id} className="flex items-center gap-2 text-xs">
                        <span className="w-10 font-mono text-text-muted">{w.label.slice(0, 4)}</span>
                        <div className="flex flex-1 flex-wrap items-center gap-1" style={{ color: w.color }}>
                          {shown === 0 ? (
                            <span className="font-mono text-[11px] text-text-faint">—</span>
                          ) : (
                            <>
                              {Array.from({ length: shown }).map((_, idx) => (
                                <WeatherUnitGlyph key={idx} kind={w.id} />
                              ))}
                              {extra > 0 && (
                                <span className="font-mono text-[11px] text-text-muted">+{extra}</span>
                              )}
                            </>
                          )}
                        </div>
                        <span className="font-mono tabular-nums text-text-muted">
                          {pct(count / weather.withWeather)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
              <p className="text-xs text-text-muted">
                1 symbol = 1 show. Multi-day events can earn more than one weather badge.
              </p>
            </section>
          )}

          {/* When You Go Out: Polar Rose 12-Month Wheel + Stacked Pip Weekday Skyline */}
          {(rhythm.showDays > 0 || rhythm.monthEvents > 0) && (
            <section className={`${card} flex flex-col justify-between space-y-3`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className={kicker}>Calendar rhythm</p>
                  <h2 className={sectionTitle}>When you go out</h2>
                </div>
                {rhythm.monthEvents > 0 && (
                  <Segmented
                    label="Month chart style"
                    compact
                    value={seasonVisual}
                    onChange={setSeasonVisual}
                    options={[
                      { value: 'wheel', label: 'Wheel' },
                      { value: 'strip', label: 'Strip' },
                    ]}
                  />
                )}
              </div>

              {rhythm.monthEvents > 0 &&
                (seasonVisual === 'wheel' ? (
                  <div className="flex flex-col items-center">
                    <svg
                      viewBox="0 0 230 230"
                      className="h-auto w-full max-w-[235px]"
                      role="img"
                      aria-label={`Monthly show distribution across ${plural(rhythm.monthEvents, 'event')}`}
                    >
                      <circle cx="115" cy="115" r="82" fill="none" stroke="var(--la-line)" strokeDasharray="2 3" />
                      <circle cx="115" cy="115" r="56" fill="none" stroke="var(--la-line)" strokeDasharray="2 3" />
                      {rhythm.months.map((m, i) => {
                        const innerR = 30;
                        const maxR = 82;
                        const a0 = (i * 30 - 90 - 13) * (Math.PI / 180);
                        const a1 = (i * 30 - 90 + 13) * (Math.PI / 180);
                        const midA = (i * 30 - 90) * (Math.PI / 180);
                        const r = m.count > 0 ? innerR + (m.count / maxMonthCount) * (maxR - innerR) : innerR + 4;
                        const x0 = 115 + innerR * Math.cos(a0);
                        const y0 = 115 + innerR * Math.sin(a0);
                        const x1 = 115 + r * Math.cos(a0);
                        const y1 = 115 + r * Math.sin(a0);
                        const x2 = 115 + r * Math.cos(a1);
                        const y2 = 115 + r * Math.sin(a1);
                        const x3 = 115 + innerR * Math.cos(a1);
                        const y3 = 115 + innerR * Math.sin(a1);
                        const lx = 115 + (maxR + 17) * Math.cos(midA);
                        const ly = 115 + (maxR + 17) * Math.sin(midA) + 4;
                        const isSel = i === activeMonthIdx;
                        const opacity = m.count === 0 ? 0.08 : 0.28 + (m.count / maxMonthCount) * 0.72;

                        return (
                          <g key={m.label}>
                            <path
                              d={`M ${x0.toFixed(1)} ${y0.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)} L ${x3.toFixed(1)} ${y3.toFixed(1)} A ${innerR} ${innerR} 0 0 0 ${x0.toFixed(1)} ${y0.toFixed(1)} Z`}
                              fill="var(--la-accent-fill)"
                              fillOpacity={isSel ? 1 : opacity}
                              stroke={isSel ? 'var(--la-text)' : 'var(--la-surface-1)'}
                              strokeWidth={isSel ? 1.8 : 1}
                              className="cursor-pointer"
                              onMouseEnter={() => setHoveredMonth(i)}
                              onClick={() => setHoveredMonth(i)}
                            >
                              <title>{`${m.label}: ${plural(m.count, 'event')}`}</title>
                            </path>
                            <text
                              x={lx}
                              y={ly}
                              textAnchor="middle"
                              fontSize="11"
                              fontFamily="var(--font-mono)"
                              fill={isSel ? 'var(--la-text)' : 'var(--la-text-muted)'}
                              fontWeight={isSel ? 700 : 400}
                            >
                              {m.label[0]}
                            </text>
                          </g>
                        );
                      })}
                      <circle cx="115" cy="115" r="28" fill="var(--la-surface-1)" stroke="var(--la-line)" strokeWidth="1.2" />
                      <text
                        x="115"
                        y="112"
                        textAnchor="middle"
                        fontSize="12"
                        fontFamily="var(--font-mono)"
                        fontWeight="700"
                        fill="var(--la-accent)"
                      >
                        {activeMonth.label.toUpperCase()}
                      </text>
                      <text
                        x="115"
                        y="126"
                        textAnchor="middle"
                        fontSize="11"
                        fontFamily="var(--font-mono)"
                        fill="var(--la-text)"
                      >
                        {activeMonth.count}
                      </text>
                    </svg>
                    <span className="font-mono text-[11px] tabular-nums text-text-faint">
                      {plural(rhythm.monthEvents, 'event')} with month
                    </span>
                  </div>
                ) : (
                  <div className="space-y-1.5 py-3">
                    <div className="flex justify-between font-mono text-xs tabular-nums text-text-muted">
                      <span>Month rhythm</span>
                      <span>{plural(rhythm.monthEvents, 'event')}</span>
                    </div>
                    <div className="grid grid-cols-12 gap-1">
                      {rhythm.months.map((m) => {
                        const alpha = m.count === 0 ? 0.08 : 0.2 + (m.count / maxMonthCount) * 0.75;
                        return (
                          <div
                            key={m.label}
                            title={`${m.label}: ${plural(m.count, 'event')}`}
                            className="relative flex h-10 flex-col items-center justify-center overflow-hidden border border-line font-mono text-xs"
                          >
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0"
                              style={{ background: 'var(--la-accent-fill)', opacity: alpha }}
                            />
                            <span className="relative text-text">{m.label[0]}</span>
                            <span className="relative text-[10px] text-text-muted">{m.count}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}

              {/* Stacked-Pip Equalizer for Weekdays (Show Days) */}
              {rhythm.showDays > 0 && (
                <div className="space-y-1.5 border-t border-line pt-3">
                  <div className="flex justify-between font-mono text-[11px] tabular-nums text-text-muted">
                    <span>Weekdays</span>
                    <span>
                      {plural(rhythm.showDays, 'show day')} · {rhythm.datedEvents} dated
                    </span>
                  </div>
                  <div className="grid grid-cols-7 items-end gap-1.5 pt-1">
                    {rhythm.weekdays.map((w) => {
                      const pips = w.count > 0 ? Math.max(1, Math.round((w.count / maxWeekday) * 7)) : 0;
                      const isWeekend = w.day === 5 || w.day === 6 || w.day === 0;
                      const isPeak = peakWeekday?.label === w.label && w.count > 0;
                      return (
                        <div
                          key={w.label}
                          className="flex flex-col items-center gap-1"
                          title={`${w.label}: ${plural(w.count, 'show day')}`}
                        >
                          <div className="flex h-14 w-full flex-col-reverse justify-start gap-0.5">
                            {Array.from({ length: pips }).map((_, idx) => (
                              <span
                                key={idx}
                                className="h-1.5 w-full"
                                style={{
                                  background: isWeekend ? 'var(--la-accent-fill)' : 'var(--la-line-strong)',
                                }}
                              />
                            ))}
                          </div>
                          <span
                            className={`font-mono text-xs ${isPeak ? 'font-bold text-accent' : 'text-text-muted'}`}
                          >
                            {w.label.slice(0, 2)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* 5. Row 4: Collectible Show Habits Stamp Wall */}
      {habits.items.length > 0 && (
        <section className={`${card} space-y-4`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <p className={kicker}>Earned stamps</p>
              <h2 className={sectionTitle}>Show habits</h2>
            </div>
            <span className="font-mono text-xs text-text-muted">Tap any stamp to filter Table</span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {habits.items.map((h, idx) => {
              const isHero = idx < 3;
              const ringR = 16;
              const ringC = 2 * Math.PI * ringR;
              const ringDash = Math.max(0.08, h.share) * ringC;
              return (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => onOpenTable(`badge=${h.id}`)}
                  className="group flex items-center gap-3 rounded-card border border-line bg-surface-2 p-3.5 text-left transition-colors hover:border-line-strong"
                >
                  <div className="relative flex h-12 w-12 shrink-0 items-center justify-center">
                    <svg viewBox="0 0 40 40" className="h-12 w-12 -rotate-90" aria-hidden="true">
                      <circle cx="20" cy="20" r={ringR} fill="none" stroke="var(--la-line)" strokeWidth="3" />
                      <circle
                        cx="20"
                        cy="20"
                        r={ringR}
                        fill="none"
                        stroke={isHero ? 'var(--la-accent-fill)' : 'var(--la-second)'}
                        strokeWidth="3"
                        strokeDasharray={`${ringDash.toFixed(1)} ${ringC.toFixed(1)}`}
                      />
                    </svg>
                    <span className={`absolute ${isHero ? 'text-accent' : 'text-text'}`}>
                      <HabitEmblem id={h.id} />
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-1">
                      <span className="truncate text-sm font-semibold text-text group-hover:text-accent">
                        {BADGE_LABELS[h.id]}
                      </span>
                      <span className="poster-head shrink-0 text-xl tabular-nums text-text">{h.count}</span>
                    </div>
                    <p className="truncate text-xs text-text-muted">{HABIT_DESC[h.id]}</p>
                    <p className="mt-0.5 font-mono text-[11px] tabular-nums text-text-faint">
                      {pct(h.share)} of shows
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
};
