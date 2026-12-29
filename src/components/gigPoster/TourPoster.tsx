import React from 'react';
import type { PosterTemplateProps } from './SwissPoster';
import { FestivalLogoMark } from '../FestivalLogoMark';

export const TourPoster: React.FC<PosterTemplateProps> = ({ model, onOpenEvent }) => {
  const { press, tour, totals, logos, keepsake, options } = model;
  const twoCol = tour.columns === 2;
  const isSparse = model.density === 'sparse';

  return (
    <div
      className="gp-inner justify-between gap-2.5"
      style={{ fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif" }}
    >
      {/* Classic tour merch back-print header */}
      <div className="space-y-1 text-center">
        <div
          className="font-mono text-[9px] uppercase tracking-[0.22em]"
          style={{ color: press.inkMuted }}
        >
          OFFICIAL LIVE ITINERARY · {model.filterLabel.toUpperCase()}
        </div>
        <h3
          className="m-0 uppercase leading-[0.9] tracking-[0.04em]"
          style={{
            fontFamily: "'Anton', Impact, sans-serif",
            fontSize: isSparse ? 'clamp(34px, 8.5vw, 48px)' : 'clamp(28px, 7vw, 40px)',
            color: press.ink,
          }}
        >
          {model.scopeLabel} WORLD TOUR
        </h3>
        <div
          className="mx-auto flex items-center justify-center gap-3 font-mono text-[9px] uppercase tracking-[0.14em]"
          style={{ color: press.spot1 }}
        >
          <span>{totals.shows} DATES</span>
          <span>·</span>
          <span>{totals.cities} CITIES</span>
          <span>·</span>
          <span>{totals.venues} VENUES</span>
        </div>
      </div>

      {/* Chronological routing list (1-col sparse/typical, 2-col heavy/overflow) */}
      <div className="min-h-0 flex-1 overflow-hidden">
        <ol
          className={
            twoCol
              ? 'grid grid-cols-2 gap-x-3 gap-y-1'
              : isSparse
                ? 'flex h-full flex-col justify-center gap-2.5'
                : 'space-y-1.5'
          }
        >
          {tour.rows.map((row) => (
            <li
              key={row.id}
              className="min-w-0 border-b pb-1"
              style={{ borderColor: `color-mix(in oklab, ${press.inkMuted} 30%, transparent)` }}
            >
              <button
                type="button"
                onClick={() => onOpenEvent(row.id)}
                aria-label={`Open ${row.title} (${row.dateLabel})`}
                className="gp-btn flex w-full items-baseline justify-between gap-1.5 text-left"
              >
                <span
                  className={`shrink-0 font-mono font-semibold uppercase tabular-nums ${
                    twoCol ? 'w-[46px] text-[8.5px]' : 'w-[60px] text-[10px]'
                  }`}
                  style={{ color: press.spot1 }}
                >
                  {row.dateLabel}
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={`flex items-center gap-1 font-bold leading-tight ${
                      twoCol ? 'text-[9.5px]' : isSparse ? 'text-[13px]' : 'text-[11px]'
                    }`}
                  >
                    <span className="truncate">{row.title}</span>
                    {row.fiveStar && (
                      <span
                        className="shrink-0 font-mono text-[9px]"
                        style={{ color: press.spot2 }}
                        aria-label="5 stars"
                      >
                        ★5
                      </span>
                    )}
                  </span>
                  {!twoCol && (row.venue || row.city) && (
                    <span
                      className="block truncate text-[9.5px]"
                      style={{
                        fontFamily: "'Newsreader', Georgia, serif",
                        fontStyle: 'italic',
                        color: press.inkMuted,
                      }}
                    >
                      {[row.venue, row.city].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </span>
                {twoCol && row.city && (
                  <span
                    className="max-w-[34%] shrink-0 truncate font-mono text-[8px] uppercase"
                    style={{ color: press.inkMuted }}
                  >
                    {row.city.split(',')[0]}
                  </span>
                )}
                {!twoCol && row.logo && (
                  <span className="gp-logo-slot gp-logo-slot--sm shrink-0">
                    <FestivalLogoMark
                      logoKey={row.logo.logoKey}
                      width={row.logo.width}
                      height={row.logo.height}
                      treatment={row.logo.treatment}
                      alt={row.logo.label}
                      decorative
                      className="gp-logo-mark"
                    />
                  </span>
                )}
              </button>
            </li>
          ))}
        </ol>
      </div>

      {/* Overflow footer + optional logos + Personal Keepsake TOP CREW */}
      <div className="space-y-1.5">
        {tour.moreDates > 0 && (
          <div
            className="text-center font-mono text-[10px] font-semibold uppercase tracking-[0.16em]"
            style={{ color: press.spot2 }}
          >
            + {tour.moreDates} MORE DATES
          </div>
        )}

        {logos.length > 0 && twoCol && (
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-0.5">
            {logos.slice(0, 4).map((logo) => (
              <span key={logo.logoKey} className="gp-logo-slot gp-logo-slot--sm" title={logo.label}>
                <FestivalLogoMark
                  logoKey={logo.logoKey}
                  width={logo.width}
                  height={logo.height}
                  treatment={logo.treatment}
                  alt={logo.label}
                  className="gp-logo-mark"
                />
              </span>
            ))}
          </div>
        )}

        <div
          className="flex items-center justify-between gap-2 border-t pt-1.5 font-mono text-[9px] uppercase tracking-[0.12em]"
          style={{ borderColor: press.ink, color: press.inkMuted }}
        >
          {keepsake && keepsake.topCrew.length > 0 ? (
            <span className="truncate">
              TOP CREW · {keepsake.topCrew.map((c) => `${c.name} (${c.count})`).join(' · ')}
            </span>
          ) : (
            <span>STUBSETS ARCHIVE</span>
          )}
          <span className="shrink-0">{options.ratio}</span>
        </div>
      </div>
    </div>
  );
};
