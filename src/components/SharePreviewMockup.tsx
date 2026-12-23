import React, { useMemo } from 'react';
import { Calendar, Globe, Image as ImageIcon, MapPin, Tag } from 'lucide-react';
import type { ShareSettings } from '../server/share/types';
import type { LoggedEvent } from '../server/events/types';
import { attendanceOf } from '../server/events/attendance';
import { eventYear, formatOf, whenLabel } from '../services/format';
import { cityOf } from '../services/table';
import { artistSummaries } from '../services/artists';
import { ArtistAvatar } from './ui/ArtistAvatar';
import type { MemberPortraitsResponse } from '../services/portraits';

interface Props {
  settings: ShareSettings;
  events: LoggedEvent[];
  today: string;
  portraits: MemberPortraitsResponse | null;
}

interface PreviewRow {
  id: string;
  name: string;
  year: string;
  dateLabel: string;
  venue: string | null;
  city: string | null;
  format: string | null;
}

const FALLBACK_ROWS: PreviewRow[] = [
  {
    id: 'sample-1',
    name: 'Dreamstate SoCal',
    year: '2026',
    dateLabel: 'Nov 20, 2026',
    venue: 'Queen Mary Waterfront',
    city: 'Long Beach, CA',
    format: 'Festival',
  },
  {
    id: 'sample-2',
    name: 'John Summit',
    year: '2026',
    dateLabel: 'Dec 12, 2026',
    venue: 'LA Memorial Coliseum',
    city: 'Los Angeles, CA',
    format: 'Club night',
  },
];

// Live miniature mockup of the public Share page and social link preview card.
// Updates immediately as the owner toggles Show exact dates, Show venues, Show format, and preview photos.
export const SharePreviewMockup: React.FC<Props> = ({ settings, events, today, portraits }) => {
  const pastEvents = useMemo(
    () => events.filter((e) => attendanceOf(e, today) === 'went'),
    [events, today],
  );

  const sampleRows = useMemo<PreviewRow[]>(() => {
    if (pastEvents.length === 0) return FALLBACK_ROWS;
    // Prefer events that have venue + format + date so every toggle visibly changes something.
    const scored = [...pastEvents].sort((a, b) => {
      const score = (e: LoggedEvent) =>
        (e.venue ? 2 : 0) + (formatOf(e) ? 2 : 0) + (e.startDate ? 1 : 0);
      const diff = score(b) - score(a);
      if (diff !== 0) return diff;
      return (b.startDate ?? '').localeCompare(a.startDate ?? '');
    });
    return scored.slice(0, 3).map((e) => ({
      id: e.id,
      name: e.name,
      year: String(eventYear(e) ?? today.slice(0, 4)),
      dateLabel: whenLabel(e) ?? String(eventYear(e) ?? ''),
      venue: e.venue ?? null,
      city: cityOf(e) ?? null,
      format: formatOf(e) ?? null,
    }));
  }, [pastEvents, today]);

  const orderedRows = useMemo(() => {
    const copy = [...sampleRows];
    if (settings.showDates) {
      return copy.sort((a, b) => b.year.localeCompare(a.year) || b.dateLabel.localeCompare(a.dateLabel));
    }
    return copy.sort((a, b) => b.year.localeCompare(a.year) || a.name.localeCompare(b.name));
  }, [sampleRows, settings.showDates]);

  const topArtists = useMemo(() => artistSummaries(pastEvents).slice(0, 3), [pastEvents]);
  const displayName = settings.displayName.trim() || 'Your name';
  const showsCount = pastEvents.length || 2;
  const artistsCount = useMemo(() => artistSummaries(pastEvents).length || 5, [pastEvents]);

  return (
    <aside aria-label="Live preview of your shared page" className="space-y-4">
      {/* Shared page preview */}
      <div className="overflow-hidden rounded-card border border-line-strong bg-surface-1 shadow-sm">
        <div className="flex items-center justify-between gap-2 border-b border-line bg-surface-2 px-3 py-2">
          <div className="flex items-center gap-1.5 text-[11px] font-mono text-text-muted">
            <Globe className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>Page preview</span>
          </div>
          <span className="rounded-full bg-accent-tint px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-accent">
            Live
          </span>
        </div>

        <div className="space-y-3 p-4">
          <div className="flex items-baseline justify-between gap-2 border-b border-line pb-2.5">
            <div className="min-w-0">
              <p className="poster-head truncate text-xl text-text">{displayName}</p>
              <p className="font-mono text-[11px] tabular-nums text-text-muted">
                {showsCount} {showsCount === 1 ? 'show' : 'shows'} · {artistsCount} {artistsCount === 1 ? 'artist' : 'artists'}
              </p>
            </div>
            <span className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-text-faint">
              {settings.showDates ? 'By date' : 'By year · A–Z'}
            </span>
          </div>

          <ul className="divide-y divide-line">
            {orderedRows.map((row, idx) => {
              const showYearHeading = !settings.showDates && (idx === 0 || orderedRows[idx - 1].year !== row.year);
              const placeText = settings.showVenues
                ? [row.venue, row.city].filter(Boolean).join(' · ')
                : row.city ?? 'City only';
              return (
                <React.Fragment key={row.id}>
                  {showYearHeading && (
                    <li className="bg-surface-2/60 px-2 py-1 font-mono text-[11px] font-semibold tabular-nums text-text-muted">
                      {row.year}
                    </li>
                  )}
                  <li className="space-y-1 py-2.5 first:pt-1 last:pb-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                      <span className="text-sm font-medium text-text">{row.name}</span>
                      {settings.showDates && (
                        <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-text-muted">
                          <Calendar className="h-3 w-3 shrink-0" aria-hidden="true" />
                          {row.dateLabel}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
                      {placeText && (
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span>{placeText}</span>
                        </span>
                      )}
                      {settings.showFormat && row.format && (
                        <span className="inline-flex items-center gap-1 rounded-control bg-surface-3 px-1.5 py-0.5 text-[11px] text-text-muted">
                          <Tag className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                          {row.format}
                        </span>
                      )}
                    </div>
                  </li>
                </React.Fragment>
              );
            })}
          </ul>

          <p className="border-t border-line pt-2 text-[11px] text-text-faint">
            Sample of {pastEvents.length ? 'your past shows' : 'example shows'}. Companions, notes, ratings, prices &amp; upcoming plans stay private.
          </p>
        </div>
      </div>

      {/* Social / link preview card */}
      <div className="overflow-hidden rounded-card border border-line bg-surface-1">
        <div className="flex items-center justify-between gap-2 border-b border-line bg-surface-2 px-3 py-1.5">
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-text-muted">
            <ImageIcon className="h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
            Link preview card
          </span>
          <span className="font-mono text-[10px] text-text-faint">
            {settings.previewPhotos ? 'With artist photos' : 'Text only'}
          </span>
        </div>

        <div className="p-3">
          {settings.previewPhotos ? (
            <div className="space-y-2.5 rounded-control border border-line bg-page p-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="poster-head text-lg text-text">{displayName} · Most seen</span>
                <span className="font-mono text-[11px] tabular-nums text-text-muted">{showsCount} shows</span>
              </div>
              {topArtists.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2.5">
                  {topArtists.map((a) => (
                    <div key={a.key} className="flex items-center gap-1.5 rounded-full border border-line bg-surface-1 py-1 pl-1 pr-2.5">
                      <ArtistAvatar name={a.name} artistKey={a.key} portraits={portraits} size="sm" />
                      <span className="max-w-[7rem] truncate text-xs font-medium text-text">{a.name}</span>
                      <span className="font-mono text-[11px] font-semibold tabular-nums text-accent">{a.events.length}×</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-text-muted">Your top artists and their photos appear here once you log shows.</p>
              )}
            </div>
          ) : (
            <div className="rounded-control border border-line bg-page px-3 py-2.5">
              <p className="text-xs font-semibold text-text">{displayName}'s shows</p>
              <p className="text-[11px] text-text-muted">
                {showsCount} shows · {artistsCount} artists · Read-only concert archive (no preview picture)
              </p>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
