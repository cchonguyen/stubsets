import React, { useState } from 'react';
import { canonicalApi, inboxApi } from '../../services/lineupApi';
import type { Edition } from '../../server/lineup/types';
import { weatherLine, weekendLabel } from '../../services/format';
import { Button } from '../ui/Button';
import { Equalizer } from '../ui/Equalizer';
import { Pill } from '../ui/Pill';
import { brandUrl, buildManageUrl, canonicalArtistUrl, isModifiedClick, rememberManageSearch, seriesUrl } from '../../services/manageNav';
import { editionStatusWords, openEditionLink, useCanonicalArtistLookup } from './types';
import { EditionReloadControls } from './EditionReloadControls';
import { EditionFactsForm } from './EditionFactsForm';
import { EditionLineupPanel } from './EditionLineupPanel';

// One edition as a record (owner only). Missing data reads "Not known"; nothing is filled in.
// Each act shows its billing role, B2B partners, set, day, stage and set times, and each source
// shows its quote, or the "Admin curated" badge for the owner's own curation.
export const EditionDetail: React.FC<{
  edition: Edition;
  onEditLineup: () => void;
  onFactsSaved: (edition: Edition) => void;
  onStartMerge?: () => void;
}> = ({ edition, onEditLineup, onFactsSaved, onStartMerge }) => {
  const [editingFacts, setEditingFacts] = useState(false);
  const [verifying, setVerifying] = useState(false);
  // The last verify or undo result, kept with its edition id so it never shows on another edition.
  const [verifyNote, setVerifyNote] = useState<{ editionId: string; text: string; changeId?: string; verifiedActs?: string[] } | null>(null);
  const verifyError = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.');
  // Announced but not held: the edition keeps its facts and is no longer offered as a match. Undo in History.
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelNote, setCancelNote] = useState<{ editionId: string; text: string } | null>(null);
  const toggleCancelled = async () => {
    const next = !edition.cancelled;
    setCancelBusy(true);
    try {
      await canonicalApi.setEditionCancelled(edition.id, next);
      setCancelNote({ editionId: edition.id, text: next ? 'Marked cancelled. It is no longer offered as a match. Undo in History.' : 'Cancelled mark cleared.' });
      onFactsSaved({ ...edition, cancelled: next ? true : null });
    } catch (e) {
      setCancelNote({ editionId: edition.id, text: `Could not save. ${verifyError(e)}` });
    } finally {
      setCancelBusy(false);
    }
  };
  const verifyEdition = async () => {
    setVerifying(true);
    try {
      const r = await canonicalApi.verifyEdition(edition.id);
      const verifiedActs = r.verifiedActs ?? edition.performances.filter((p) => p.verification === 'candidate').map((p) => p.artistKey);
      const actKeys = new Set(verifiedActs);
      const performances =
        actKeys.size > 0
          ? edition.performances.map((p) => (actKeys.has(p.artistKey) ? { ...p, verification: 'verified' as const } : p))
          : edition.performances;
      const text =
        verifiedActs.length > 0
          ? `Verified edition and ${verifiedActs.length} ${verifiedActs.length === 1 ? 'act' : 'acts'}. Members can now see them.`
          : 'Verified. Members can now see it.';
      setVerifyNote({ editionId: edition.id, text, changeId: r.changeId ?? undefined, verifiedActs });
      onFactsSaved({ ...edition, status: 'verified', performances });
    } catch (e) {
      setVerifyNote({ editionId: edition.id, text: `Could not verify. ${verifyError(e)}` });
    } finally {
      setVerifying(false);
    }
  };
  const undoVerify = async (changeId: string) => {
    setVerifying(true);
    try {
      await inboxApi.undo(changeId, edition.id);
      const revertKeys = new Set(verifyNote?.editionId === edition.id ? (verifyNote.verifiedActs ?? []) : []);
      const performances =
        revertKeys.size > 0
          ? edition.performances.map((p) => (revertKeys.has(p.artistKey) ? { ...p, verification: 'candidate' as const } : p))
          : edition.performances;
      setVerifyNote({ editionId: edition.id, text: 'Undone. The edition is provisional again.' });
      onFactsSaved({ ...edition, status: 'provisional', performances });
    } catch (e) {
      // Keep the change id so Undo can be tried again.
      setVerifyNote({ editionId: edition.id, text: `Could not undo. ${verifyError(e)}`, changeId });
    } finally {
      setVerifying(false);
    }
  };
  // Clashfinder "Find lineup" / "Reload lineup": starts an owner lookup with no event attached, so the result
  // goes to Lookups for review (preserving verified citations and set times).
  const [findingLineup, setFindingLineup] = useState(false);
  const [reloadOpen, setReloadOpen] = useState(false);
  const [lineupNote, setLineupNote] = useState<{ editionId: string; text: string; lookupsLink?: boolean } | null>(null);
  const hasLineup = edition.performances.length > 0;
  const canLookupWithoutLink = edition.seriesKind === 'festival';
  const [lineupLink, setLineupLink] = useState('');
  const lookupsHref = buildManageUrl(
    { scope: 'archive', section: 'lookups' },
    typeof window !== 'undefined' ? window.location.pathname : '/app',
  );
  const findLineup = async (overrideUrl?: string) => {
    const chosenUrl = (overrideUrl ?? lineupLink).trim();
    if (!canLookupWithoutLink && !chosenUrl) {
      setLineupNote({ editionId: edition.id, text: 'Paste a lineup link to look up this edition.' });
      return;
    }
    setFindingLineup(true);
    try {
      const res = await fetch(`/api/manage/canonical/editions/${encodeURIComponent(edition.id)}/find-lineup`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(chosenUrl ? { lineupUrl: chosenUrl } : {}),
          ...(hasLineup ? { replaceConfirmed: true } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof body?.error === 'string' ? body.error : `Request failed (${res.status})`);
      setReloadOpen(false);
      setLineupLink('');
      setLineupNote({
        editionId: edition.id,
        text: hasLineup ? 'Lineup reload started.' : 'Lineup lookup started.',
        lookupsLink: true,
      });
    } catch (e) {
      setLineupNote({ editionId: edition.id, text: `Could not start the lookup. ${verifyError(e)}` });
    } finally {
      setFindingLineup(false);
    }
  };
  // Paste set times (docs/specs/pasted-set-times.md): read in code, the link is never visited. Reviewed under Lookups.
  const [pasting, setPasting] = useState(false);
  const pasteSets = async (url: string, text: string) => {
    setPasting(true);
    try {
      const res = await fetch(`/api/manage/canonical/editions/${encodeURIComponent(edition.id)}/paste-sets`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, text }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof body?.error === 'string' ? body.error : `Request failed (${res.status})`);
      setLineupNote({ editionId: edition.id, text: 'Pasted set times sent. Review them under Lookups.' });
    } catch (e) {
      setLineupNote({ editionId: edition.id, text: `Could not read the pasted set times. ${verifyError(e)}` });
    } finally {
      setPasting(false);
    }
  };
  const lineupStatus = lineupNote?.editionId === edition.id ? lineupNote : null;
  const note = verifyNote?.editionId === edition.id ? verifyNote : null;
  // Owner refresh of the edition's weather. A change is in the edition history, so Undo is there.
  const [weatherBusy, setWeatherBusy] = useState(false);
  const [weatherStatus, setWeatherStatus] = useState<{ editionId: string; text: string } | null>(null);
  const refreshWeather = async () => {
    setWeatherBusy(true);
    try {
      const r = await canonicalApi.refreshWeather(edition.id);
      if (r.changed && r.weather) onFactsSaved({ ...edition, weather: r.weather });
      setWeatherStatus({
        editionId: edition.id,
        text: r.changed ? 'Weather refreshed. The change is in the edition history.' : r.note ?? 'The archive has no new reading. The stored record is kept.',
      });
    } catch (e) {
      setWeatherStatus({ editionId: edition.id, text: `Could not refresh the weather. ${verifyError(e)}` });
    } finally {
      setWeatherBusy(false);
    }
  };
  const weatherNote = weatherStatus?.editionId === edition.id ? weatherStatus : null;
  const dates = [edition.startDate, edition.endDate && edition.endDate !== edition.startDate ? `to ${edition.endDate}` : null].filter(Boolean).join(' ');
  const inheritSeriesPlace = edition.seriesKind !== 'tour';
  const facts: Array<{ label: string; value: string | undefined; fromSeries?: boolean }> = [
    { label: 'Year', value: String(edition.year) },
    { label: 'Dates', value: dates || undefined },
    { label: 'Venue', value: edition.venue },
    {
      label: 'City',
      value: edition.city || (inheritSeriesPlace ? edition.seriesCity : undefined),
      fromSeries: !edition.city && inheritSeriesPlace && Boolean(edition.seriesCity),
    },
    {
      label: 'Region',
      value: edition.region || (inheritSeriesPlace ? edition.seriesRegion : undefined),
      fromSeries: !edition.region && inheritSeriesPlace && Boolean(edition.seriesRegion),
    },
    {
      label: 'Country',
      value: edition.country || (inheritSeriesPlace ? edition.seriesCountry : undefined),
      fromSeries: !edition.country && inheritSeriesPlace && Boolean(edition.seriesCountry),
    },
    { label: 'Status', value: editionStatusWords(edition.status) },
  ];
  const artistLookup = useCanonicalArtistLookup();
  const seriesHref = edition.seriesSlug ? seriesUrl(edition.seriesSlug) : null;
  const brandHref = edition.seriesBrandId ? brandUrl(edition.seriesBrandId) : null;
  return (
    <div className="space-y-4">
      {(edition.seriesBrand || (edition.seriesArtistKeys && edition.seriesArtistKeys.length > 0) || edition.seriesSlug) && (
        <nav aria-label="Edition hierarchy" className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
          {edition.seriesBrand && (
            brandHref ? (
              <a href={brandHref} onClick={(ev) => openEditionLink(ev, brandHref)} className="font-medium text-accent hover:underline">
                {edition.seriesBrand}
              </a>
            ) : (
              <span className="font-medium text-text">{edition.seriesBrand}</span>
            )
          )}
          {!edition.seriesBrand && edition.seriesArtistKeys?.map((k, idx) => (
            <React.Fragment key={k}>
              {idx > 0 && <span aria-hidden>,</span>}
              <a href={canonicalArtistUrl(k)} onClick={(ev) => openEditionLink(ev, canonicalArtistUrl(k))} className="font-medium text-accent hover:underline">
                {artistLookup.labelOf(k)}
              </a>
            </React.Fragment>
          ))}
          {(edition.seriesBrand || (edition.seriesArtistKeys && edition.seriesArtistKeys.length > 0)) && edition.seriesSlug && <span aria-hidden>›</span>}
          {edition.seriesSlug && seriesHref && (
            <a href={seriesHref} onClick={(ev) => openEditionLink(ev, seriesHref)} className="font-medium text-accent hover:underline">
              {edition.seriesName ?? edition.seriesSlug}
            </a>
          )}
          <span aria-hidden>›</span>
          <span className="text-text">{edition.name}</span>
        </nav>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-xl font-normal text-text">
            {edition.name} {edition.cancelled && <Pill tone="warn">Cancelled</Pill>}
          </h3>
          <p className="text-xs text-text-muted">Catalog record. Your personal log is not changed.</p>
          {cancelNote?.editionId === edition.id && (
            <p className="text-xs text-text-muted" role="status">{cancelNote.text}</p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {edition.status === 'provisional' && (
            <Button variant="primary" onClick={() => void verifyEdition()} disabled={verifying}>
              {verifying && <Equalizer size="sm" />} Verify for everyone
            </Button>
          )}
          {!editingFacts && <Button onClick={() => setEditingFacts(true)}>Edit facts</Button>}
          {!hasLineup && (
            <Button onClick={() => void findLineup()} disabled={findingLineup}>
              {findingLineup && <Equalizer size="sm" />} Find lineup
            </Button>
          )}
          {hasLineup && (
            <Button onClick={() => setReloadOpen((open) => !open)} disabled={findingLineup}>
              {findingLineup && <Equalizer size="sm" />} Reload lineup
            </Button>
          )}
          <Button onClick={onEditLineup}>Edit lineup</Button>
          {edition.weather && (
            <Button onClick={() => void refreshWeather()} disabled={weatherBusy}>
              {weatherBusy && <Equalizer size="sm" />} Refresh weather
            </Button>
          )}
          {onStartMerge && <Button onClick={onStartMerge}>Merge with…</Button>}
          <Button onClick={() => void toggleCancelled()} disabled={cancelBusy}>
            {cancelBusy && <Equalizer size="sm" />} {edition.cancelled ? 'Not cancelled' : 'Mark cancelled'}
          </Button>
        </div>
      </div>
      <EditionReloadControls
        edition={edition}
        hasLineup={hasLineup}
        reloadOpen={reloadOpen}
        canLookupWithoutLink={canLookupWithoutLink}
        lineupLink={lineupLink}
        onLineupLinkChange={setLineupLink}
        findingLineup={findingLineup}
        onStartReload={() => void findLineup()}
        onCancelReload={() => setReloadOpen(false)}
        pasting={pasting}
        onPasteSets={(url, text) => void pasteSets(url, text)}
        lineupStatus={lineupStatus}
        lookupsHref={lookupsHref}
      />
      {edition.weather && (
        <div className="space-y-1 text-xs text-text-muted">
          <p className="text-text">Weather, {edition.weather.place}. Read from the Open-Meteo archive.</p>
          <ul className="space-y-0.5">
            {edition.weather.days.map((d) => (
              <li key={d.date}>
                <span className="font-mono tabular-nums">{d.date}</span>: {weatherLine(d) || 'No reading'}
              </li>
            ))}
          </ul>
        </div>
      )}
      {weatherNote && <p className="text-sm text-text-muted" role="status">{weatherNote.text}</p>}
      {(edition.status === 'provisional' || note) && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {edition.status === 'provisional' && <span className="text-xs text-text-muted">Members entered this. Verifying makes it autofill for everyone.</span>}
          {note && (
            <>
              <span className="text-text-muted" role="status">{note.text}</span>
              {note.changeId && (
                <button onClick={() => void undoVerify(note.changeId!)} disabled={verifying} className="text-accent hover:underline disabled:opacity-40">
                  Undo
                </button>
              )}
            </>
          )}
        </div>
      )}
      {editingFacts ? (
        <EditionFactsForm
          edition={edition}
          onCancel={() => setEditingFacts(false)}
          onSaved={(saved) => {
            setEditingFacts(false);
            onFactsSaved(saved);
          }}
        />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-wider text-text-muted">Series</dt>
              <dd className="flex flex-wrap items-center gap-1.5">
                {edition.seriesSlug ? (
                  <>
                    {seriesHref ? (
                      <a
                        href={seriesHref}
                        onClick={(e) => {
                          if (isModifiedClick(e)) return;
                          e.preventDefault();
                          window.history.pushState({ fromManageList: true }, '', seriesHref);
                          rememberManageSearch(new URL(seriesHref, window.location.origin).search);
                          window.dispatchEvent(new PopStateEvent('popstate'));
                        }}
                        className="text-accent hover:underline"
                      >
                        {edition.seriesName ?? edition.seriesSlug}
                      </a>
                    ) : (
                      <span className="text-text">{edition.seriesName ?? edition.seriesSlug}</span>
                    )}
                    {edition.seriesBrand && (
                      brandHref ? (
                        <a href={brandHref} onClick={(ev) => openEditionLink(ev, brandHref)} className="hover:underline">
                          <Pill tone="accent">{edition.seriesBrand}</Pill>
                        </a>
                      ) : (
                        <Pill tone="accent">{edition.seriesBrand}</Pill>
                      )
                    )}
                  </>
                ) : (
                  <span className="italic text-text-muted">None</span>
                )}
              </dd>
            </div>
            {facts.map((item) => (
              <div key={item.label}>
                <dt className="font-mono text-[11px] uppercase tracking-wider text-text-muted">{item.label}</dt>
                <dd className={`${item.value ? 'text-text' : 'italic text-text-muted'}${item.value && (item.label === 'Year' || item.label === 'Dates') ? ' font-mono tabular-nums' : ''}`}>
                  {item.value ?? 'Not known'}
                  {item.fromSeries && <span className="ml-1 text-xs text-text-muted">(from series)</span>}
                </dd>
              </div>
            ))}
          </dl>
          {edition.weekends && edition.weekends.length > 0 && (
            <div className="space-y-1">
              <p className="font-mono text-[11px] uppercase tracking-wider text-text-muted">Weekends</p>
              <div className="flex flex-wrap gap-1.5">
                {edition.weekends.map((w) => (
                  <Pill key={w.weekend} tone="neutral">
                    {weekendLabel(w)}
                  </Pill>
                ))}
              </div>
            </div>
          )}
          <p className="text-xs text-text-muted">
            Facts source: {edition.factSourceNote ? <span className="text-text">{edition.factSourceNote}</span> : <span className="italic text-text-muted">No source note for these facts yet.</span>}
          </p>
        </>
      )}
      <EditionLineupPanel performances={edition.performances} />
    </div>
  );
};
