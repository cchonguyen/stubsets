import React from 'react';
import { SOURCE_LABELS } from '../../services/lineupApi';
import type { EditionPerformance } from '../../server/lineup/types';
import { Ledger } from '../ui/Ledger';
import { Pill } from '../ui/Pill';
import { canonicalArtistUrl, isModifiedClick, rememberManageSearch } from '../../services/manageNav';

const BILLING_WORDS: Record<string, string> = { headliner: 'Headliner', support: 'Support' };

const ActRecord: React.FC<{ act: EditionPerformance; partners: string[] }> = ({ act, partners }) => {
  const artistKey = (act as { canonicalArtistKey?: string }).canonicalArtistKey || act.artistKey || act.name;
  const artistLink = artistKey ? canonicalArtistUrl(artistKey) : null;
  return (
    <Ledger.Row className="space-y-2 text-sm">
      <div className="flex flex-wrap items-baseline gap-2">
        {artistLink ? (
          <a
            href={artistLink}
            onClick={(e) => {
              if (isModifiedClick(e)) return;
              e.preventDefault();
              window.history.pushState({ fromManageList: true }, '', artistLink);
              rememberManageSearch(new URL(artistLink, window.location.origin).search);
              window.dispatchEvent(new PopStateEvent('popstate'));
            }}
            className="font-medium text-text hover:text-accent hover:underline"
          >
            {act.name}
          </a>
        ) : (
          <span className="font-medium text-text">{act.name}</span>
        )}
        <Pill tone="neutral">{BILLING_WORDS[act.billing ?? ''] ?? 'Artist'}</Pill>
        {act.verification === 'candidate' && <Pill tone="warn">Candidate</Pill>}
        {partners.length > 0 && <span className="text-xs text-text-muted">B2B with {partners.join(', ')}</span>}
      </div>
      <p className="text-xs text-text-muted">
        Set: {act.set ?? 'Not known'} · Day: {act.days.join(', ') || 'Not known'} · Stage: {act.stages.join(', ') || 'Not known'}
      </p>
      {act.schedule && act.schedule.length > 0 && !act.sources.some((s) => s.sets && s.sets.length > 0) && (
        <div className="space-y-0.5 border-l-2 border-line pl-2.5 text-xs">
          {act.schedule.map((t, j) => (
            <p key={j} className="font-mono tabular-nums text-text-muted">
              Set time: {[t.day, t.stage, t.start && t.end ? `${t.start} to ${t.end}` : t.start ?? t.end].filter(Boolean).join(' · ') || 'Not known'}
            </p>
          ))}
        </div>
      )}
      {act.sources.length === 0 && <p className="text-xs text-bad">No source stored for this act.</p>}
      {act.sources.map((s, i) => {
        const curated = s.extractor === 'admin_curation';
        return (
          <div key={i} className="space-y-1 border-l-2 border-line pl-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              {curated ? <Pill tone="accent">Admin curated</Pill> : <span className="text-text">{SOURCE_LABELS[s.sourceType] ?? s.sourceType}</span>}
              {s.sourceUrl ? (
                <a href={s.sourceUrl} target="_blank" rel="noreferrer" className="text-accent hover:underline">Source link</a>
              ) : (
                <span className="text-text-muted">No link</span>
              )}
            </div>
            {s.quotedSpan ? <blockquote className="font-display italic text-text">“{s.quotedSpan}”</blockquote> : <p className="text-text-muted">{curated ? 'Curated by you, no quote.' : 'No quote stored.'}</p>}
            {s.sets && s.sets.length > 0 ? (
              s.sets.map((t, j) => (
                <p key={j} className="font-mono tabular-nums text-text-muted">
                  Set time: {[t.day, t.stage, t.start && t.end ? `${t.start} to ${t.end}` : t.start ?? t.end].filter(Boolean).join(' · ') || 'Not known'}
                </p>
              ))
            ) : (
              <p className="text-text-muted">Set times: not timed by this source.</p>
            )}
          </div>
        );
      })}
    </Ledger.Row>
  );
};

export const EditionLineupPanel: React.FC<{ performances: EditionPerformance[] }> = ({ performances }) => {
  if (performances.length === 0) {
    return <p className="text-sm text-text-muted">No acts recorded for this edition.</p>;
  }
  const names = new Map(performances.map((p) => [p.artistKey, p.name]));
  const candidates = performances.filter((p) => p.verification === 'candidate').length;
  return (
    <>
      {candidates > 0 && (
        <p className="text-xs text-warn">
          {candidates} {candidates === 1 ? 'act' : 'acts'} not yet verified. Each shows as a candidate until a second source agrees or the owner verifies it.
        </p>
      )}
      <Ledger>
        {performances.map((p) => (
          <ActRecord key={p.artistKey} act={p} partners={(p.b2b ?? []).map((k) => names.get(k) ?? k)} />
        ))}
      </Ledger>
    </>
  );
};
