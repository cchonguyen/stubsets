import React, { useState } from 'react';
import type { PosterTemplateProps } from './SwissPoster';
import type { PosterArtist } from '../../services/gigPoster';

export const RisoPoster: React.FC<PosterTemplateProps> = ({ model, onOpenArtist }) => {
  const { press, riso, totals, portrait, keepsake, options } = model;
  const [imgFailed, setImgFailed] = useState(false);
  const showPhoto = Boolean(portrait && !imgFailed);
  const isTall = options.ratio === '9:16';

  const renderTier = (acts: PosterArtist[], sizeClass: string, bullet = '·') => {
    if (acts.length === 0) return null;
    return (
      <div
        className={`flex flex-wrap items-baseline justify-center gap-x-2 ${
          riso.tight ? 'gap-y-0.5 leading-[1.02]' : 'gap-y-1 leading-[1.1]'
        }`}
      >
        {acts.map((a, i) => {
          const isFav = options.highlightFavorites && a.favourite;
          const color = isFav ? press.spot2 : a.tier === 1 ? press.spot1 : press.ink;
          return (
            <React.Fragment key={a.key}>
              <button
                type="button"
                onClick={() => onOpenArtist(a.key)}
                aria-label={`Open ${a.name} (${a.count} ${a.count === 1 ? 'show' : 'shows'})`}
                className={`gp-btn uppercase tracking-[0.02em] ${sizeClass}`}
                style={{
                  color,
                  fontFamily:
                    a.tier === 1
                      ? "'Anton', Impact, sans-serif"
                      : "'Plus Jakarta Sans', system-ui, sans-serif",
                  fontWeight: a.tier === 1 ? 400 : a.tier === 2 ? 800 : 600,
                }}
              >
                {a.name}
                {options.proportionalScale && a.count > 1 && (
                  <sup
                    className="ml-0.5 font-mono text-[0.45em]"
                    style={{ color: press.inkMuted }}
                  >
                    {a.count}
                  </sup>
                )}
              </button>
              {i < acts.length - 1 && (
                <span aria-hidden="true" className="text-[10px]" style={{ color: press.inkMuted }}>
                  {bullet}
                </span>
              )}
            </React.Fragment>
          );
        })}
      </div>
    );
  };

  return (
    <div
      className="gp-inner justify-between gap-2.5 text-center"
      style={{ '--gp-misreg': `${options.misregistrationPx}px` } as React.CSSProperties}
    >
      {/* Riso overprint masthead */}
      <div className="space-y-1">
        <div
          className="font-mono text-[9px] uppercase tracking-[0.22em]"
          style={{ color: press.inkMuted }}
        >
          STUBSETS PRESENTS · {model.filterLabel.toUpperCase()} LINEUP
        </div>
        <div className="flex items-center justify-center gap-3">
          <div className="gp-riso-title-wrap">
            <span
              aria-hidden="true"
              className="gp-riso-title-ghost block"
              style={{
                fontFamily: "'Anton', Impact, sans-serif",
                fontSize: isTall ? 'clamp(42px, 11vw, 60px)' : 'clamp(36px, 9.5vw, 52px)',
              }}
            >
              {model.scopeLabel}
            </span>
            <h3
              className="gp-riso-title-main m-0"
              style={{
                fontFamily: "'Anton', Impact, sans-serif",
                fontSize: isTall ? 'clamp(42px, 11vw, 60px)' : 'clamp(36px, 9.5vw, 52px)',
              }}
            >
              {model.scopeLabel}
            </h3>
          </div>

          {showPhoto && portrait && (
            <div
              className="gp-duotone-wrap shrink-0 rounded-[2px]"
              data-dark={press.isDark ? 'true' : 'false'}
              style={{ width: isTall ? 72 : 56, height: isTall ? 72 : 56 }}
              title={`Most seen: ${portrait.name}`}
            >
              <img
                src={portrait.urlLg}
                alt=""
                crossOrigin="anonymous"
                onError={() => setImgFailed(true)}
                className="gp-duotone-img"
              />
              <span aria-hidden="true" className="gp-duotone-tint" />
            </div>
          )}
        </div>
      </div>

      {/* Tiered lineup wall */}
      <div className="flex min-h-0 flex-1 flex-col justify-center gap-2.5 overflow-hidden py-1">
        {riso.totalActs === 0 ? (
          <p className="font-mono text-xs uppercase" style={{ color: press.inkMuted }}>
            {totals.shows} {totals.shows === 1 ? 'show' : 'shows'} logged · no acts marked yet
          </p>
        ) : (
          <>
            {renderTier(
              riso.tier1,
              options.proportionalScale
                ? riso.tight
                  ? 'text-[22px] sm:text-[26px]'
                  : 'text-[26px] sm:text-[32px]'
                : 'text-[18px] sm:text-[20px]',
              '◆',
            )}
            {renderTier(
              riso.tier2,
              options.proportionalScale
                ? riso.tight
                  ? 'text-[13px] sm:text-[15px]'
                  : 'text-[15px] sm:text-[18px]'
                : 'text-[13px] sm:text-[15px]',
              '·',
            )}
            {renderTier(
              riso.tier3,
              riso.tight ? 'text-[10px] sm:text-[11px]' : 'text-[11px] sm:text-[12px]',
              '/',
            )}
            {riso.moreActs > 0 && (
              <div
                className="pt-1 font-mono text-[10px] font-semibold uppercase tracking-[0.16em]"
                style={{ color: press.spot1 }}
              >
                + {riso.moreActs} MORE ACTS
              </div>
            )}
          </>
        )}
      </div>

      {/* Footer telemetry + Personal Keepsake AVG ★ pill only */}
      <div
        className="flex items-center justify-between border-t pt-1.5 font-mono text-[9px] uppercase tracking-[0.14em]"
        style={{ borderColor: press.inkMuted, color: press.inkMuted }}
      >
        <span>
          {totals.shows} SHOWS · {totals.acts} ACTS
        </span>
        {keepsake?.avgRating !== undefined ? (
          <span
            className="rounded-full border px-2 py-0.5 font-semibold"
            style={{ borderColor: press.spot2, color: press.spot2 }}
          >
            AVG ★ {keepsake.avgRating.toFixed(1)}
          </span>
        ) : (
          <span>{totals.cities > 0 ? `${totals.cities} CITIES` : 'STUBSETS'}</span>
        )}
      </div>
    </div>
  );
};
