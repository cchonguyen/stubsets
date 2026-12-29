import React from 'react';
import type { GigPosterModel } from '../../services/gigPoster';
import { FestivalLogoMark } from '../FestivalLogoMark';

export interface PosterTemplateProps {
  model: GigPosterModel;
  onOpenArtist: (key: string) => void;
  onOpenEvent: (id: string) => void;
}

export const SwissPoster: React.FC<PosterTemplateProps> = ({ model, onOpenArtist }) => {
  const { press, totals, months, swissArtists, logos, topCities, topVenues, keepsake, options } = model;
  const maxMonth = Math.max(1, ...months.map((m) => m.count));
  const isTall = options.ratio === '9:16';

  return (
    <div
      className="gp-inner justify-between gap-3"
      style={{ fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif" }}
    >
      {/* Top Swiss grid header */}
      <div className="space-y-2">
        <div
          className="flex items-center justify-between border-b pb-1.5 font-mono text-[10px] uppercase tracking-[0.18em]"
          style={{ borderColor: press.ink, color: press.inkMuted }}
        >
          <span>STUBSETS · ARCHIVE INDEX</span>
          <span>
            {model.filterLabel.toUpperCase()} · {options.ratio}
          </span>
        </div>

        <div className="flex items-end justify-between gap-2">
          <h3
            className="m-0 leading-[0.86] tracking-[-0.03em]"
            style={{
              fontFamily: "'Anton', Impact, sans-serif",
              fontSize: model.density === 'sparse' ? 'clamp(44px, 12vw, 66px)' : 'clamp(38px, 10vw, 56px)',
              color: press.ink,
            }}
          >
            {model.scopeLabel}
          </h3>
          <div className="flex items-baseline gap-3 text-right">
            <div>
              <div
                className="font-mono text-[9px] uppercase tracking-[0.14em]"
                style={{ color: press.inkMuted }}
              >
                Shows
              </div>
              <div
                className="text-2xl font-extrabold leading-none tabular-nums"
                style={{ color: press.spot1 }}
              >
                {totals.shows}
              </div>
            </div>
            <div>
              <div
                className="font-mono text-[9px] uppercase tracking-[0.14em]"
                style={{ color: press.inkMuted }}
              >
                Acts
              </div>
              <div className="text-2xl font-extrabold leading-none tabular-nums">{totals.acts}</div>
            </div>
            <div>
              <div
                className="font-mono text-[9px] uppercase tracking-[0.14em]"
                style={{ color: press.inkMuted }}
              >
                Cities
              </div>
              <div className="text-2xl font-extrabold leading-none tabular-nums">{totals.cities}</div>
            </div>
          </div>
        </div>
      </div>

      {/* 12-month density grid */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between font-mono text-[9px] uppercase tracking-[0.14em]" style={{ color: press.inkMuted }}>
          <span>Monthly Rhythm</span>
          <span className="flex gap-2">
            {model.yearOnlyCount > 0 && <span>+{model.yearOnlyCount} YEAR ONLY</span>}
            {model.undatedCount > 0 && <span>+{model.undatedCount} UNDATED</span>}
          </span>
        </div>
        <div
          className="grid grid-cols-12 items-end gap-1 border-b pb-1.5"
          style={{ height: isTall ? 78 : model.density === 'sparse' ? 66 : 56, borderColor: press.inkMuted }}
        >
          {months.map((m) => {
            const pct = m.count > 0 ? Math.max(18, Math.round((m.count / maxMonth) * 100)) : 6;
            const active = m.count > 0;
            return (
              <div key={m.month} className="flex h-full flex-col items-center justify-end gap-0.5">
                {active && (
                  <span className="font-mono text-[8px] font-semibold tabular-nums" style={{ color: press.ink }}>
                    {m.count}
                  </span>
                )}
                <span
                  className="block w-full rounded-[1px]"
                  style={{
                    height: `${pct}%`,
                    backgroundColor: active ? (m.count === maxMonth ? press.spot2 : press.spot1) : press.inkMuted,
                    opacity: active ? 1 : 0.22,
                  }}
                />
              </div>
            );
          })}
        </div>
        <div className="grid grid-cols-12 gap-1 text-center font-mono text-[8px]" style={{ color: press.inkMuted }}>
          {months.map((m) => (
            <span key={m.month}>{m.short.slice(0, 1)}</span>
          ))}
        </div>
      </div>

      {/* Clean artist roster */}
      {swissArtists.length > 0 && (
        <div className="min-h-0 flex-1 space-y-1.5">
          <div
            className="flex items-center justify-between border-b pb-1 font-mono text-[9px] uppercase tracking-[0.14em]"
            style={{ borderColor: press.inkMuted, color: press.inkMuted }}
          >
            <span>Artist Roster</span>
            <span>{totals.venues} Venues</span>
          </div>
          <ol className="grid grid-cols-2 gap-x-3 gap-y-1">
            {swissArtists.map((a, idx) => (
              <li key={a.key} className="min-w-0">
                <button
                  type="button"
                  onClick={() => onOpenArtist(a.key)}
                  aria-label={`Open ${a.name} (${a.count} ${a.count === 1 ? 'show' : 'shows'})`}
                  className="gp-btn flex w-full items-baseline justify-between gap-1 text-[11px] leading-tight"
                >
                  <span className="flex min-w-0 items-baseline gap-1.5">
                    <span className="font-mono text-[9px]" style={{ color: press.inkMuted }}>
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <span
                      className="truncate font-semibold"
                      style={{
                        color: options.highlightFavorites && a.favourite ? press.spot2 : press.ink,
                      }}
                    >
                      {a.name}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-[9px] tabular-nums" style={{ color: press.inkMuted }}>
                    {a.count}×
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* 9:16 Expansion zone: Top Cities & Venues */}
      {isTall && (topCities.length > 0 || topVenues.length > 0) && (
        <div
          className="grid grid-cols-2 gap-3 border-t pt-2"
          style={{ borderColor: press.inkMuted }}
        >
          {topCities.length > 0 && (
            <div className="space-y-1">
              <div className="font-mono text-[9px] uppercase tracking-[0.14em]" style={{ color: press.inkMuted }}>
                Top Cities
              </div>
              <ul className="space-y-0.5 text-[10px]">
                {topCities.slice(0, 4).map((c) => (
                  <li key={c.label} className="flex justify-between gap-1">
                    <span className="truncate font-medium">{c.label}</span>
                    <span className="font-mono tabular-nums" style={{ color: press.inkMuted }}>
                      {c.count}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {topVenues.length > 0 && (
            <div className="space-y-1">
              <div className="font-mono text-[9px] uppercase tracking-[0.14em]" style={{ color: press.inkMuted }}>
                Top Venues
              </div>
              <ul className="space-y-0.5 text-[10px]">
                {topVenues.slice(0, 4).map((v) => (
                  <li key={v.label} className="flex justify-between gap-1">
                    <span className="truncate font-medium">{v.label}</span>
                    <span className="font-mono tabular-nums" style={{ color: press.inkMuted }}>
                      {v.count}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Optional Festival Logos strip */}
      {logos.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-3 border-t pt-2"
          style={{ borderColor: press.inkMuted }}
        >
          {logos.slice(0, 5).map((logo) => (
            <span key={logo.logoKey} className="gp-logo-slot" title={logo.label}>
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

      {/* Footer rail (includes Personal Keepsake TOP CREW + AVG ★ when unlocked) */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-t pt-1.5 font-mono text-[9px] uppercase tracking-[0.12em]"
        style={{ borderColor: press.ink, color: press.inkMuted }}
      >
        {keepsake && (keepsake.topCrew.length > 0 || keepsake.avgRating !== undefined) ? (
          <>
            <span className="truncate">
              {keepsake.topCrew.length > 0
                ? `TOP CREW · ${keepsake.topCrew.map((c) => `${c.name} (${c.count})`).join(' · ')}`
                : 'STUBSETS.COM'}
            </span>
            {keepsake.avgRating !== undefined && (
              <span className="shrink-0 font-semibold" style={{ color: press.spot1 }}>
                AVG ★ {keepsake.avgRating.toFixed(1)}
              </span>
            )}
          </>
        ) : (
          <>
            <span>STUBSETS.COM</span>
            <span>{totals.festivals > 0 ? `${totals.festivals} FESTIVALS` : `${totals.shows} SHOWS`}</span>
          </>
        )}
      </div>
    </div>
  );
};
