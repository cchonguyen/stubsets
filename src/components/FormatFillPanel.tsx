import React, { useState } from 'react';
import { canonicalApi, eventsApi } from '../services/lineupApi';
import { formatLabel, HOUSE_RULES, SETTING_LABELS } from '../shared/formats';
import { planOldNotes, type NotePlanRow } from '../shared/formatNotes';
import type { LoggedEvent } from '../server/events/types';
import type { FormatFillPlan } from '../server/events/formatFill';
import type { VenueFormatSeedPlan } from '../server/canon/venueFormatSeed';
import { Ledger } from './ui/Ledger';

const BATCH = 4; // FORMAT_FILL_BATCH on the server

// Fill Formats (docs/specs/format-and-badges.md): editions with an empty Format that a code rule can fill, with the
// reason for each. Nothing changes until Fill; each fill is logged and can be undone in Changes.
export const FormatFillPanel: React.FC<{ events?: LoggedEvent[]; onDone?: () => void }> = ({ events = [], onDone }) => {
  const [plan, setPlan] = useState<FormatFillPlan | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    setBusy('load');
    try {
      setPlan(await canonicalApi.formatFillPlan());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not check the editions.');
    } finally {
      setBusy(null);
    }
  };

  const fillAll = async () => {
    if (!plan?.fills.length) return;
    setBusy('all');
    setNotice(null);
    const ids = plan.fills.map((f) => f.editionId);
    let filled = 0;
    let left = 0;
    try {
      for (let i = 0; i < ids.length; i += BATCH) {
        const r = await canonicalApi.formatFillApply(ids.slice(i, i + BATCH));
        filled += r.filled.length;
        left += r.left;
      }
      setNotice(left ? `Filled ${filled}. ${left} more need another press.` : `Filled ${filled}. Each one can be undone in Changes.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not fill the editions.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
    <VenueFormatSeed onDone={onDone} />
    <OldNotes events={events} onDone={onDone} />
    <section aria-label="Fill Formats" className="space-y-2 rounded-card border border-line bg-surface-1 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-base font-normal text-text">Fill Formats</h3>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void load()}
          className="min-h-11 rounded-control border border-line-strong px-2.5 py-1 text-xs text-text hover:bg-surface-2 disabled:opacity-50 sm:min-h-9"
        >
          {busy === 'load' ? 'Checking…' : plan ? 'Check again' : 'Check editions'}
        </button>
      </div>
      {!plan && (
        <p className="text-xs text-text-muted">
          Finds editions with no Format that a rule can fill: words in the name, festival dates or series, or the venue's label. Nothing changes until you press Fill.
        </p>
      )}
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {notice && <p role="status" className="text-sm text-text-muted">{notice}</p>}
      {plan && plan.fills.length === 0 && <p className="text-sm text-text-muted">Nothing to fill.</p>}
      {plan && plan.noClue > 0 && (
        <p className="font-mono text-xs tabular-nums text-text-muted">{plan.noClue} editions with no Format have no clue, so they stay empty.</p>
      )}
      {plan && plan.fills.length > 0 && (
        <>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void fillAll()}
            className="min-h-11 rounded-control border border-transparent bg-accent-tint px-2.5 py-1 font-mono text-xs tabular-nums text-text hover:bg-row-hover disabled:opacity-50 sm:min-h-9"
          >
            {busy === 'all' ? 'Filling…' : `Fill all (${plan.fills.length})`}
          </button>
          <Ledger>
            {plan.fills.map((f) => (
              <Ledger.Row key={f.editionId} edge="none" className="flex-col items-stretch gap-0.5 px-3 py-2 text-sm">
                <span className="block text-text">
                  <span className="font-medium">{f.name}</span>
                  {f.venue && <span className="text-text-muted"> at {f.venue}</span>}
                </span>
                <span className="block text-xs text-text-muted">
                  <span className="text-text">{formatLabel(f.guess.format)}</span>: {f.guess.reason}
                </span>
              </Ledger.Row>
            ))}
          </Ledger>
        </>
      )}
    </section>
    </>
  );
};

const ruleLabel = (k: string) => HOUSE_RULES.find((r) => r.key === k)?.label ?? k;

// One-time seed of canonical_venues.default_format and setting from Manage venue labels (0086).
const VenueFormatSeed: React.FC<{ onDone?: () => void }> = ({ onDone }) => {
  const [plan, setPlan] = useState<VenueFormatSeedPlan | null>(null);
  const [cleanup, setCleanup] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setBusy('load');
    setError(null);
    try {
      setPlan(await canonicalApi.venueFormatSeedPlan());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not check venue labels.');
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    setBusy('apply');
    setError(null);
    setNotice(null);
    try {
      const r = await canonicalApi.venueFormatSeedApply({
        venueIds: plan?.rows.map((row) => row.venueId),
        cleanupStandaloneSettingLabels: cleanup,
      });
      setNotice(
        [
          `Updated ${r.updated} ${r.updated === 1 ? 'venue' : 'venues'}.`,
          r.cleanedLinks ? `Removed ${r.cleanedLinks} redundant Indoor/Outdoor label ${r.cleanedLinks === 1 ? 'link' : 'links'}.` : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
      await load();
      onDone?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not apply venue formats.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label="Venue Formats & Settings from labels" className="space-y-2 rounded-card border border-line bg-surface-1 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-base font-normal text-text">Venue Formats &amp; Settings</h3>
          <p className="text-xs text-text-muted">
            Seed shared venue Setting (Indoor/Outdoor) and default Format from your Manage venue labels. Shows inherit them live.
          </p>
        </div>
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => void load()}
          className="min-h-11 rounded-control border border-line-strong bg-surface-2 px-3 py-1 text-xs text-text hover:bg-row-hover disabled:opacity-50 sm:min-h-9"
        >
          {busy === 'load' ? 'Checking…' : plan ? 'Check again' : 'Preview venue seed'}
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {notice && <p role="status" className="text-sm text-text-muted">{notice}</p>}
      {plan && (
        plan.rows.length > 0 || plan.standaloneSettingLinks > 0 ? (
          <div className="space-y-2">
            {plan.standaloneSettingLinks > 0 && (
              <label className="flex items-center gap-2 text-xs text-text-muted">
                <input type="checkbox" checked={cleanup} onChange={(e) => setCleanup(e.target.checked)} />
                Remove {plan.standaloneSettingLinks} redundant standalone Indoor/Outdoor Manage label {plan.standaloneSettingLinks === 1 ? 'link' : 'links'} after seeding
              </label>
            )}
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void apply()}
              className="min-h-11 rounded-control border border-transparent bg-accent-tint px-2.5 py-1 font-mono text-xs tabular-nums text-text hover:bg-row-hover disabled:opacity-50 sm:min-h-9"
            >
              {busy === 'apply' ? 'Applying…' : `Apply (${plan.rows.length} venues)`}
            </button>
            {plan.rows.length > 0 && (
              <Ledger>
                {plan.rows.map((r) => (
                  <Ledger.Row key={r.venueId} edge="none" className="flex-col items-stretch gap-0.5 px-3 py-2 text-sm">
                    <span className="block text-text">
                      <span className="font-medium">{r.venueName}</span>{' '}
                      <span className="text-text-muted">· {r.labels.join(', ')}</span>
                    </span>
                    <span className="block text-xs text-text-muted">
                      {[r.defaultFormat && `Default Format: ${formatLabel(r.defaultFormat)}`, r.setting && `Setting: ${SETTING_LABELS[r.setting]}`].filter(Boolean).join(' · ')}
                    </span>
                  </Ledger.Row>
                ))}
              </Ledger>
            )}
          </div>
        ) : (
          <p className="text-xs text-text-muted">Every labelled venue already has its Setting and default Format set.</p>
        )
      )}
    </section>
  );
};

// Your old Format notes, mapped once: type words become the edition Format, Free and No phones become house rules,
// setting words are dropped. The plan shows first; Apply writes each edition through the event's Format route.
const OldNotes: React.FC<{ events: LoggedEvent[]; onDone?: () => void }> = ({ events, onDone }) => {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rows: NotePlanRow[] = planOldNotes(events.map((e) => ({ id: e.id, name: e.name, format: e.format, editionId: e.editionId, editionFormat: e.editionFormat, editionHouseRules: e.editionHouseRules })));
  if (!rows.length && !notice) return null;

  const apply = async () => {
    setBusy(true);
    setError(null);
    let done = 0;
    try {
      for (const r of rows) {
        await eventsApi.setFormat(r.eventId, { ...(r.format ? { format: r.format } : {}), ...(r.houseRules.length ? { houseRules: r.houseRules } : {}) });
        done += 1;
      }
      setNotice(`Saved ${done} from your old notes. Each can be undone in the edition's Changes.`);
      onDone?.();
    } catch (err) {
      setError(`Saved ${done}, then stopped. ${err instanceof Error ? err.message : ''}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Your old Format notes" className="space-y-2 rounded-card border border-line bg-surface-1 p-3">
      <h3 className="font-display text-base font-normal text-text">Your old Format notes</h3>
      <p className="text-xs text-text-muted">
        Your old notes, sorted onto the shared Format list. Indoor, Outdoor and Rooftop are left out because Setting covers them. Nothing changes until you press Apply.
      </p>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {notice && <p role="status" className="text-sm text-text-muted">{notice}</p>}
      {rows.length > 0 && (
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => void apply()}
            className="min-h-11 rounded-control border border-transparent bg-accent-tint px-2.5 py-1 font-mono text-xs tabular-nums text-text hover:bg-row-hover disabled:opacity-50 sm:min-h-9"
          >
            {busy ? 'Saving…' : `Apply (${rows.length})`}
          </button>
          <Ledger>
            {rows.map((r) => (
              <Ledger.Row key={r.editionId} edge="none" className="flex-col items-stretch gap-0.5 px-3 py-2 text-sm">
                <span className="block text-text">
                  <span className="font-medium">{r.name}</span> <span className="text-text-muted">· “{r.note}”</span>
                </span>
                <span className="block text-xs text-text-muted">
                  {[r.format && `Format: ${formatLabel(r.format)}`, r.houseRules.length && `House rules: ${r.houseRules.map(ruleLabel).join(', ')}`, r.dropped.length && `Left out: ${r.dropped.join(', ')}`].filter(Boolean).join(' · ')}
                </span>
              </Ledger.Row>
            ))}
          </Ledger>
        </>
      )}
    </section>
  );
};
