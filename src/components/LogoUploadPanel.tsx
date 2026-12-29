import React, { useRef, useState } from 'react';
import type { LogoTreatment } from '../server/lineup/types';
import { LOGO_TREATMENT_OPTIONS, prepareLogoFileForUpload } from '../services/logoUpload';
import { FestivalLogoMark } from './FestivalLogoMark';
import { Button } from './ui/Button';
import { Equalizer } from './ui/Equalizer';
import { Notice } from './ui/Notice';
import { Pill } from './ui/Pill';

export interface LogoSlotValue {
  key?: string | null;
  width?: number | null;
  height?: number | null;
  treatment?: LogoTreatment | null;
  sourceName?: string | null;
}

export interface LogoUploadPanelProps {
  scope: 'brand' | 'series';
  name: string;
  ownLogo: LogoSlotValue;
  inheritedLogo?: LogoSlotValue;
  onUpload: (payload: { dataUrl?: string; treatment: LogoTreatment }) => Promise<void>;
  onRemove: () => Promise<void>;
}

interface SwatchDef {
  id: string;
  label: string;
  bg: string;
  ink: string;
  border: string;
}

const PREVIEW_SWATCHES: SwatchDef[] = [
  { id: 'dark', label: 'Dark', bg: '#161513', ink: '#f2ede4', border: 'rgba(255,255,255,0.12)' },
  { id: 'light', label: 'Light', bg: '#f6f1e7', ink: '#1d1a16', border: 'rgba(29,26,22,0.14)' },
  { id: 'thermal', label: 'Thermal / Riso', bg: '#fbf8f1', ink: '#1c2b59', border: 'rgba(28,43,89,0.18)' },
];

export const LogoUploadPanel: React.FC<LogoUploadPanelProps> = ({
  scope,
  name,
  ownLogo,
  inheritedLogo,
  onUpload,
  onRemove,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [draftDataUrl, setDraftDataUrl] = useState<string | null>(null);
  const [draftTreatment, setDraftTreatment] = useState<LogoTreatment>(
    ownLogo.treatment ?? inheritedLogo?.treatment ?? 'full_color',
  );
  const [rasterNote, setRasterNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasOwn = Boolean(ownLogo.key);
  const hasInherited = !hasOwn && Boolean(inheritedLogo?.key);
  const effectiveLogo: LogoSlotValue | null = hasOwn ? ownLogo : hasInherited ? inheritedLogo! : null;
  const activeTreatment: LogoTreatment = draftDataUrl
    ? draftTreatment
    : hasOwn
      ? draftTreatment
      : (inheritedLogo?.treatment ?? draftTreatment);

  const onFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setRasterNote(null);
    try {
      const prepared = await prepareLogoFileForUpload(file);
      setDraftDataUrl(prepared.dataUrl);
      if (prepared.rasterizedFromSvg) {
        setRasterNote('SVG rasterized to transparent PNG in your browser before upload.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSave = async () => {
    if (busy) return;
    if (!draftDataUrl && !hasOwn) return;
    setBusy(true);
    setError(null);
    try {
      await onUpload({
        ...(draftDataUrl ? { dataUrl: draftDataUrl } : {}),
        treatment: draftTreatment,
      });
      setDraftDataUrl(null);
      setRasterNote(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async () => {
    if (busy || !hasOwn) return;
    setBusy(true);
    setError(null);
    try {
      await onRemove();
      setDraftDataUrl(null);
      setRasterNote(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const treatmentDirty = hasOwn && !draftDataUrl && draftTreatment !== (ownLogo.treatment ?? 'full_color');

  return (
    <div className="space-y-2.5 rounded-card border border-line bg-surface-1/70 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-text">Logo</span>
          {hasOwn && <Pill tone="good">{scope === 'series' ? 'Series override' : 'Set'}</Pill>}
          {hasInherited && (
            <Pill tone="neutral">
              Inherited from {inheritedLogo?.sourceName ?? 'brand'}
            </Pill>
          )}
          {!hasOwn && !hasInherited && <Pill tone="warn">Missing logo</Pill>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={inputRef}
            type="file"
            accept=".png,.webp,.jpg,.jpeg,.svg,image/png,image/webp,image/jpeg,image/svg+xml"
            aria-label={`Upload logo for ${name}`}
            className="hidden"
            onChange={(e) => void onFilePick(e)}
          />
          <Button variant="ghost" disabled={busy} onClick={() => inputRef.current?.click()}>
            {hasOwn ? 'Replace logo' : scope === 'series' && hasInherited ? 'Override logo' : 'Upload logo'}
          </Button>
          {hasOwn && (
            <Button variant="ghost" disabled={busy} onClick={() => void handleRemove()}>
              {scope === 'series' && inheritedLogo?.key ? 'Clear override' : 'Remove'}
            </Button>
          )}
        </div>
      </div>

      {error && <Notice tone="warning">{error}</Notice>}
      {rasterNote && <p className="text-xs text-text-muted">{rasterNote}</p>}

      {(draftDataUrl || hasOwn) && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs text-text-muted">
            <span>Treatment</span>
            <select
              aria-label={`Logo treatment for ${name}`}
              value={draftTreatment}
              disabled={busy}
              onChange={(e) => setDraftTreatment(e.target.value as LogoTreatment)}
              className="rounded-button border border-line bg-surface-1 px-2 py-1 text-xs text-text"
            >
              {LOGO_TREATMENT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          {(draftDataUrl || treatmentDirty) && (
            <div className="flex items-center gap-1.5">
              <Button variant="primary" disabled={busy} onClick={() => void handleSave()}>
                {busy && <Equalizer size="sm" />} {draftDataUrl ? 'Save logo' : 'Save treatment'}
              </Button>
              {draftDataUrl && (
                <Button variant="ghost" disabled={busy} onClick={() => { setDraftDataUrl(null); setRasterNote(null); }}>
                  Cancel
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {(draftDataUrl || effectiveLogo?.key) && (
        <div className="space-y-1.5">
          <p className="text-[11px] text-text-faint">
            Ticket stub preview{hasInherited && !draftDataUrl ? ' (inherited from brand)' : ''}:
          </p>
          <div className="grid grid-cols-3 gap-2">
            {PREVIEW_SWATCHES.map((swatch) => (
              <div
                key={swatch.id}
                data-logo-swatch={swatch.id}
                className="flex flex-col items-center justify-between gap-1.5 rounded-button p-2"
                style={{
                  backgroundColor: swatch.bg,
                  color: swatch.ink,
                  border: `1px solid ${swatch.border}`,
                }}
              >
                <div className="flex h-11 w-full items-center justify-center">
                  <FestivalLogoMark
                    logoKey={draftDataUrl ? null : effectiveLogo?.key}
                    previewDataUrl={draftDataUrl}
                    width={draftDataUrl ? null : effectiveLogo?.width}
                    height={draftDataUrl ? null : effectiveLogo?.height}
                    treatment={activeTreatment}
                    variant="512"
                    alt={`${name} logo preview (${swatch.label})`}
                    style={{ maxWidth: '100%', maxHeight: '40px', width: 'auto', height: '100%' }}
                  />
                </div>
                <span className="font-mono text-[10px] opacity-75">{swatch.label}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
