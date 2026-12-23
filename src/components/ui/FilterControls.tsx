import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, MapPin, Minus, SlidersHorizontal, X } from 'lucide-react';
import { CountBubble } from './Pill';

// The filter controls shared by the Table, Map and Timeline, so the same filter
// looks and behaves the same on each Explore page. Filters sit behind one
// Filters button and open as grouped pills.

// A filter as one small pill: it reads its own name until you pick a value,
// then shows the value, highlighted. Uses a custom positioned chevron so the
// caret always fits cleanly inside the pill border on every browser.
export const FilterSelect: React.FC<{
  name: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
  bare?: boolean;
}> = ({ name, value, onChange, options, bare = false }) => (
  <span className="relative inline-flex items-center">
    <select
      aria-label={name}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`field-sizing-content min-h-11 max-w-[14rem] appearance-none cursor-pointer truncate py-1 pl-3 pr-7 text-xs focus:outline-none sm:min-h-9 ${
        bare
          ? value
            ? 'bg-accent-tint font-medium text-text'
            : 'bg-transparent text-text-muted hover:text-text'
          : value
            ? 'rounded-full border border-accent-tint-line bg-accent-tint text-text focus:border-accent'
            : 'rounded-full border border-line bg-surface-1 text-text-muted hover:text-text focus:border-accent'
      }`}
    >
      <option value="">{name}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
    <ChevronDown className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
  </span>
);

// Visual group for related filters inside FilterPanel.
export const FilterGroup: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="space-y-1.5 rounded-control border border-line bg-page/60 px-2.5 py-2">
    <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-text-faint">{label}</div>
    <div className="flex flex-wrap items-center gap-1.5">{children}</div>
  </div>
);

// Two connected selects (e.g. From year – To year) rendered as one joined pill.
export const FilterRange: React.FC<{
  from: React.ReactNode;
  to: React.ReactNode;
  active?: boolean;
}> = ({ from, to, active = false }) => (
  <div
    className={`inline-flex items-center overflow-hidden rounded-full border ${
      active ? 'border-accent-tint-line bg-accent-tint/40' : 'border-line bg-surface-1'
    }`}
  >
    {from}
    <span className="px-0.5 text-xs text-text-faint" aria-hidden="true">–</span>
    {to}
  </div>
);

export interface WhereFilterProps {
  country: string;
  region: string;
  city: string;
  venue: string;
  countries: string[];
  regions: string[];
  cities: string[];
  venues: string[];
  onChange: (patch: Partial<{ country: string; region: string; city: string; venue: string }>) => void;
}

// Unified cascading location popover (Country -> State -> City -> Venue).
// Lets users combine any location levels in one menu without dead-end states.
export const WhereFilter: React.FC<WhereFilterProps> = ({
  country,
  region,
  city,
  venue,
  countries,
  regions,
  cities,
  venues,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onOutside);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onOutside);
    };
  }, [open]);

  const activeParts = [venue, city, region, country].filter(Boolean);
  const summary =
    activeParts.length === 0
      ? 'Where'
      : activeParts.length <= 2
        ? activeParts.join(', ')
        : `${activeParts.slice(0, 2).join(', ')} +${activeParts.length - 2}`;

  const q = search.trim().toLowerCase();
  const filterList = (items: string[]) => (q ? items.filter((i) => i.toLowerCase().includes(q)) : items);

  const showCountries = countries.length > 1;
  const showRegions = regions.length > 1 || Boolean(region);
  const columns: Array<{ key: 'country' | 'region' | 'city' | 'venue'; label: string; value: string; items: string[] }> = [
    ...(showCountries ? [{ key: 'country' as const, label: 'Country', value: country, items: filterList(countries) }] : []),
    ...(showRegions ? [{ key: 'region' as const, label: 'State', value: region, items: filterList(regions) }] : []),
    { key: 'city', label: 'City', value: city, items: filterList(cities) },
    { key: 'venue', label: 'Venue', value: venue, items: filterList(venues) },
  ];

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex min-h-11 max-w-[18rem] items-center gap-1.5 rounded-full border py-1 pl-3 pr-2.5 text-xs focus:border-accent focus:outline-none sm:min-h-9 ${
          activeParts.length > 0
            ? 'border-accent-tint-line bg-accent-tint font-medium text-text'
            : 'border-line bg-surface-1 text-text-muted hover:text-text'
        }`}
      >
        <MapPin className="h-3.5 w-3.5 shrink-0 text-text-muted" aria-hidden="true" />
        <span className="truncate">{summary}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-text-muted" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Filter by location"
          className="pop-in absolute left-0 top-full z-30 mt-1.5 w-[min(92vw,38rem)] space-y-2.5 rounded-card border border-line-strong bg-surface-1 p-3 shadow-xl shadow-black/30"
        >
          <div className="flex items-center justify-between gap-2">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter locations…"
              aria-label="Filter locations"
              className="min-h-9 min-w-0 flex-1 rounded-control border border-line bg-page px-2.5 py-1 text-xs text-text placeholder:text-text-faint focus:border-accent focus:outline-none"
            />
            {activeParts.length > 0 && (
              <button
                type="button"
                onClick={() => onChange({ country: '', region: '', city: '', venue: '' })}
                className="inline-flex min-h-8 items-center gap-1 rounded-control px-2 text-xs text-text-muted hover:text-text"
              >
                <X className="h-3 w-3" aria-hidden="true" /> Clear
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="inline-flex min-h-8 items-center rounded-control border border-line px-2.5 text-xs text-text-muted hover:text-text"
            >
              Done
            </button>
          </div>

          <div className={`grid gap-2.5 ${columns.length >= 4 ? 'grid-cols-2 sm:grid-cols-4' : columns.length === 3 ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-1 sm:grid-cols-2'}`}>
            {columns.map((col) => (
              <div key={col.key} className="min-w-0 space-y-1">
                <div className="flex items-center justify-between font-mono text-[10px] font-semibold uppercase tracking-wider text-text-faint">
                  <span>{col.label}</span>
                  {col.value && (
                    <button
                      type="button"
                      onClick={() => onChange({ [col.key]: '' })}
                      className="font-sans text-[10px] font-normal normal-case tracking-normal text-accent hover:underline"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div className="max-h-44 space-y-0.5 overflow-y-auto pr-0.5">
                  {col.items.length === 0 ? (
                    <p className="px-2 py-1 text-xs text-text-faint">None</p>
                  ) : (
                    col.items.map((item) => {
                      const selected = col.value.toLowerCase() === item.toLowerCase();
                      return (
                        <button
                          key={item}
                          type="button"
                          onClick={() => onChange({ [col.key]: selected ? '' : item })}
                          className={`flex w-full items-center justify-between gap-1.5 rounded-control px-2 py-1.5 text-left text-xs ${
                            selected
                              ? 'bg-accent-tint font-semibold text-text'
                              : 'text-text-muted hover:bg-surface-2 hover:text-text'
                          }`}
                        >
                          <span className="truncate">{item}</span>
                          {selected && <Check className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

// A yes or no filter as a chip that cycles: any, has it, doesn't have it.
export type YesNo = 'any' | 'yes' | 'no';
const NEXT: Record<YesNo, YesNo> = { any: 'yes', yes: 'no', no: 'any' };

export const FilterToggle: React.FC<{
  name: string;
  yes: string;
  no: string;
  value: YesNo;
  onChange: (v: YesNo) => void;
}> = ({ name, yes, no, value, onChange }) => (
  <button
    onClick={() => onChange(NEXT[value])}
    title="Tap to cycle: any, has it, doesn't"
    className={`inline-flex min-h-11 items-center gap-1 rounded-full px-2.5 py-1 text-xs sm:min-h-9 ${
      value === 'yes'
        ? 'bg-good-soft text-text'
        : value === 'no'
          ? 'bg-warn-soft text-text'
          : 'bg-neutral-soft text-text-muted hover:text-text'
    }`}
  >
    {value === 'yes' ? <Check className="h-3 w-3 text-good" /> : value === 'no' ? <Minus className="h-3 w-3 text-warn" /> : null}
    {value === 'yes' ? yes : value === 'no' ? no : name}
  </button>
);

// The button that opens the filter row. It shows how many filters are set.
export const FilterButton: React.FC<{ open: boolean; count: number; onClick: () => void }> = ({ open, count, onClick }) => (
  <button
    onClick={onClick}
    aria-expanded={open}
    className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-control border px-3 text-sm sm:min-h-9 ${
      open ? 'border-transparent bg-accent-tint text-text' : 'border-line-strong text-text-muted hover:text-text'
    }`}
  >
    <SlidersHorizontal className="h-3.5 w-3.5" /> Filters{count ? <CountBubble tone="solid">{count}</CountBubble> : null}
  </button>
);

// The panel that holds the pills. Pills wrap, and the panel only shows when open.
export const FilterPanel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="space-y-2.5 rounded-card border border-line bg-surface-1 p-3">{children}</div>
);
