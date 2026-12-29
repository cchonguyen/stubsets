import React from 'react';
import type { PosterTemplateProps } from './SwissPoster';

export const ThermalPoster: React.FC<PosterTemplateProps> = ({ model, onOpenEvent }) => {
  const { press, totals, tour, formats, barcode, keepsake, options } = model;
  const isTall = options.ratio === '9:16';
  const ledgerCap = isTall ? 14 : model.density === 'sparse' ? 6 : 8;
  const shownRows = tour.rows.slice(0, ledgerCap);
  const moreLedger = Math.max(0, tour.totalDates - shownRows.length);

  return (
    <div
      className="gp-inner justify-between gap-2"
      style={{ fontFamily: "'JetBrains Mono', 'Courier Prime', ui-monospace, monospace" }}
    >
      {/* Receipt header */}
      <div className="space-y-1.5 border-b border-dashed pb-2" style={{ borderColor: press.inkMuted }}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-[0.18em]">
              STUBSETS BOX OFFICE
            </div>
            <div className="text-[9px] uppercase" style={{ color: press.inkMuted }}>
              MANIFEST // {model.scopeLabel} // {model.filterLabel.toUpperCase()}
            </div>
          </div>
          <span className="gp-thermal-stamp text-[13px] leading-none">WENT</span>
        </div>

        <div className="grid grid-cols-4 gap-1 pt-1 text-center">
          {[
            { k: 'SHOWS', v: totals.shows },
            { k: 'ACTS', v: totals.acts },
            { k: 'VENUES', v: totals.venues },
            { k: 'CITIES', v: totals.cities },
          ].map((item) => (
            <div
              key={item.k}
              className="border py-1"
              style={{ borderColor: `color-mix(in oklab, ${press.inkMuted} 45%, transparent)` }}
            >
              <div className="text-[14px] font-bold leading-none tabular-nums">{item.v}</div>
              <div className="mt-0.5 text-[7.5px] uppercase" style={{ color: press.inkMuted }}>
                {item.k}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Format breakdown (non-empty only) */}
      {formats.length > 0 && (
        <div className="space-y-1 border-b border-dashed pb-2" style={{ borderColor: press.inkMuted }}>
          <div className="flex justify-between text-[8.5px] uppercase" style={{ color: press.inkMuted }}>
            <span>FORMAT MIX</span>
            <span>QTY</span>
          </div>
          {formats.slice(0, isTall ? 6 : 4).map((f) => (
            <div key={f.label} className="flex items-center justify-between gap-2 text-[10px]">
              <span className="truncate uppercase">{f.label}</span>
              <span className="shrink-0 tabular-nums font-semibold">
                {String(f.count).padStart(2, '0')} ({Math.round(f.share * 100)}%)
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Itemized ledger lines */}
      <div className="min-h-0 flex-1 space-y-1 overflow-hidden">
        <div className="flex justify-between text-[8.5px] uppercase" style={{ color: press.inkMuted }}>
          <span>DATE / EVENT</span>
          <span>CITY</span>
        </div>
        <ol className="space-y-1">
          {shownRows.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                onClick={() => onOpenEvent(row.id)}
                aria-label={`Open ${row.title} (${row.dateLabel})`}
                className="gp-btn flex w-full items-baseline justify-between gap-2 text-[10px] leading-tight"
              >
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span className="shrink-0 text-[8.5px]" style={{ color: press.inkMuted }}>
                    {row.dateLabel}
                  </span>
                  <span className="truncate font-semibold uppercase">{row.title}</span>
                </span>
                {row.city && (
                  <span className="max-w-[30%] shrink-0 truncate text-[8.5px] uppercase" style={{ color: press.inkMuted }}>
                    {row.city.split(',')[0]}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ol>
        {moreLedger > 0 && (
          <div className="pt-0.5 text-[9px] uppercase" style={{ color: press.inkMuted }}>
            + {moreLedger} MORE ITEMIZED DATES
          </div>
        )}
      </div>

      {/* Personal Keepsake CREW sub-block + AVG ★ telemetry + deterministic barcode */}
      <div className="space-y-1.5 border-t border-dashed pt-2" style={{ borderColor: press.inkMuted }}>
        {keepsake && keepsake.topCrew.length > 0 && (
          <div className="space-y-0.5 text-[9px] uppercase">
            <div style={{ color: press.inkMuted }}>CREW</div>
            <div className="truncate font-semibold">
              {keepsake.topCrew.map((c) => `${c.name} ×${c.count}`).join(' / ')}
            </div>
          </div>
        )}

        <div className="flex items-center justify-between text-[9px] uppercase" style={{ color: press.inkMuted }}>
          <span>
            {model.yearOnlyCount > 0 || model.undatedCount > 0
              ? `PARTIAL: ${model.yearOnlyCount + model.undatedCount}`
              : 'VERIFIED LOG'}
          </span>
          {keepsake?.avgRating !== undefined ? (
            <span className="font-semibold" style={{ color: press.spot1 }}>
              AVG ★ {keepsake.avgRating.toFixed(1)}
            </span>
          ) : (
            <span>NO. {String(totals.shows).padStart(4, '0')}</span>
          )}
        </div>

        {/* Deterministic barcode via barcodeBars */}
        <svg
          viewBox={`0 0 ${barcode.reduce((a, b) => a + b, 0)} 28`}
          preserveAspectRatio="none"
          aria-hidden="true"
          className="h-7 w-full"
        >
          {barcode.reduce<{ x: number; nodes: React.ReactNode[] }>(
            (acc, w, i) => {
              if (i % 2 === 0) {
                acc.nodes.push(
                  <rect key={i} x={acc.x} y={0} width={w} height={28} fill={press.ink} />,
                );
              }
              acc.x += w;
              return acc;
            },
            { x: 0, nodes: [] },
          ).nodes}
        </svg>
      </div>
    </div>
  );
};
