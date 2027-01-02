import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { canonicalApi, entitiesApi } from '../../services/lineupApi';
import { brandsApi, type BrandRecord } from '../../services/brandsApi';
import { hasEffectiveLogo } from '../../services/logoUpload';
import { LogoUploadPanel } from '../LogoUploadPanel';
import { SuggestInput } from '../SuggestInput';
import { Button } from '../ui/Button';
import { Equalizer } from '../ui/Equalizer';
import { Ledger } from '../ui/Ledger';
import { Notice } from '../ui/Notice';
import { Pill } from '../ui/Pill';
import { Segmented } from '../ui/Segmented';
import { buildManageUrl, canonicalArtistUrl, editionUrl, parseManageParams, seriesUrl } from '../../services/manageNav';
import { ManageList } from '../manage/ManageList';
import { clampPage, letterPages, pageSlice, sortItems, type ListItem, type SortKey } from '../../services/manageList';
import { editionStatusWords, field, messageOf, openEditionLink, useCanonicalArtistLookup } from './types';

// Brands (Global Editions): one table of brands with rename, merge into another brand,
// organization, and undo of the last change. Owner only; shared data, so no personal fields.
// A brand's series and all their editions as links, folded until tapped.
// Series open in the Series tab; editions open in place, and Back returns to Brands.
const BrandSeriesList: React.FC<{ brand: BrandRecord; open: boolean; onToggle: () => void }> = ({ brand, open, onToggle }) => {
  const listId = `brand-series-${brand.id}`;
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={listId}
        className="inline-flex min-h-11 items-center gap-1 self-start text-sm text-accent hover:underline sm:min-h-8 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        {open ? <ChevronDown className="h-4 w-4" aria-hidden /> : <ChevronRight className="h-4 w-4" aria-hidden />}
        {open ? 'Hide series and editions' : 'Show series and editions'}
      </button>
      {open && (
        <ul id={listId} className="space-y-3 border-l-2 border-line pl-3">
          {brand.series.map((s) => {
            const sUrl = seriesUrl(s.slug);
            return (
              <li key={s.slug} className="space-y-1">
                <a href={sUrl} onClick={(ev) => openEditionLink(ev, sUrl)} className="text-sm font-medium text-accent hover:underline">
                  {s.name}
                </a>
                {s.editions.length === 0 ? (
                  <p className="text-xs text-text-faint">No editions yet.</p>
                ) : (
                  <ul className="space-y-0.5">
                    {s.editions.map((e) => {
                      const eUrl = editionUrl(e.id);
                      const when = e.startDate ?? (e.year ? String(e.year) : null);
                      return (
                        <li key={e.id} className="flex flex-wrap items-baseline gap-x-2 text-sm">
                          <a href={eUrl} onClick={(ev) => openEditionLink(ev, eUrl)} className="text-text hover:text-accent hover:underline">
                            {e.name || 'Untitled edition'}
                          </a>
                          <span className="font-mono text-xs tabular-nums text-text-muted">
                            {[when, e.status ? editionStatusWords(e.status).split(' (')[0].toLowerCase() : null].filter(Boolean).join(' · ')}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

// A brand row on the list kit: the name sorts and pages it, the brand is what it shows.
type BrandRow = ListItem & { b: BrandRecord };

export const ArchiveBrands: React.FC<{ query: string; sort?: SortKey }> = ({ query, sort = 'az' }) => {
  const [page, setPage] = useState(1);
  useEffect(() => {
    setPage(1);
  }, [query, sort]);
  const [brands, setBrands] = useState<BrandRecord[] | null>(null);
  const [logoFilter, setLogoFilter] = useState<'all' | 'missing'>('all');
  const [organizations, setOrganizations] = useState<Array<{ id: string; name: string }>>([]);
  const [editing, setEditing] = useState<{ id: string; mode: 'rename' | 'merge' } | null>(null);
  const [artistDraftByBrand, setArtistDraftByBrand] = useState<Record<string, string>>({});
  const artistLookup = useCanonicalArtistLookup();
  // Deep-linked brand id from ?brand=<id> (docs/specs/event-taxonomy-and-hierarchy.md §4).
  const [focusedBrandId, setFocusedBrandId] = useState<string | undefined>(() =>
    typeof window !== 'undefined' ? parseManageParams(window.location.search).brand : undefined,
  );
  useEffect(() => {
    const sync = () => setFocusedBrandId(parseManageParams(window.location.search).brand);
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  // Brands whose series and editions are showing (folded until tapped; auto-unfolded when deep-linked).
  const [unfolded, setUnfolded] = useState<Set<string>>(() => (focusedBrandId ? new Set([focusedBrandId]) : new Set()));
  useEffect(() => {
    if (focusedBrandId) setUnfolded((prev) => (prev.has(focusedBrandId) ? prev : new Set([...prev, focusedBrandId])));
  }, [focusedBrandId]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The last change and the history entry that undoes it.
  const [notice, setNotice] = useState<{ text: string; undoId: string } | null>(null);

  const load = useCallback(
    () =>
      brandsApi
        .list()
        .then((rows) => {
          setBrands(rows);
          setError(null);
        })
        .catch((err) => setError(messageOf(err))),
    [],
  );
  useEffect(() => {
    void load();
    entitiesApi
      .list()
      .then((r) => setOrganizations(r.entities.filter((e) => e.kind === 'organization').map((e) => ({ id: e.id, name: e.name }))))
      .catch(() => setOrganizations([]));
  }, [load]);

  const orgName = useMemo(() => new Map(organizations.map((o) => [o.id, o.name])), [organizations]);
  const visible = useMemo(() => {
    const rows = brands ?? [];
    if (focusedBrandId) {
      const hit = rows.filter((b) => b.id === focusedBrandId);
      if (hit.length > 0) return hit;
    }
    const byLogo = logoFilter === 'missing' ? rows.filter((b) => !hasEffectiveLogo(b)) : rows;
    const q = query.trim().toLowerCase();
    if (!q) return byLogo;
    return byLogo.filter((b) => [b.name, ...b.aliases, ...(b.artistKeys ?? [])].some((n) => n.toLowerCase().includes(q)));
  }, [brands, query, focusedBrandId, logoFilter]);

  const rowItems: BrandRow[] = visible.map((b) => ({
    id: b.id,
    name: b.name,
    count: b.seriesCount,
    secondaryCount: b.editionCount,
    b,
  }));
  const sorted = sortItems<BrandRow>(rowItems, sort);
  const pageNow = clampPage(page, sorted.length);
  const rows = pageSlice(sorted, pageNow);
  const letters = sort === 'az' || sort === 'za' ? letterPages(sorted) : undefined;

  const run = async (text: string, action: () => Promise<{ id: string }>) => {
    setBusy(true);
    setError(null);
    try {
      const entry = await action();
      setEditing(null);
      setNotice({ text, undoId: entry.id });
      await load();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    if (!notice) return;
    await run('Undone.', () => brandsApi.undo(notice.undoId));
    setNotice(null);
  };

  return (
    <section className="space-y-3">
      {!focusedBrandId && (
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            compact
            label="Filter brands by logo"
            value={logoFilter}
            onChange={(v) => {
              setLogoFilter(v as 'all' | 'missing');
              setPage(1);
            }}
            options={[
              { value: 'all', label: 'All' },
              { value: 'missing', label: 'Missing logo' },
            ]}
          />
        </div>
      )}
      {focusedBrandId && (
        <a
          href={buildManageUrl({ scope: 'archive', section: 'brands' })}
          onClick={(e) => openEditionLink(e, buildManageUrl({ scope: 'archive', section: 'brands' }))}
          className="inline-flex min-h-11 items-center text-sm text-accent hover:underline sm:min-h-9"
        >
          ← All brands
        </a>
      )}
      {error && <Notice tone="warning">{error}</Notice>}
      {notice && (
        <div className="flex flex-wrap items-center gap-2">
          <Notice tone="success">{notice.text}</Notice>
          <Button variant="ghost" onClick={() => void undo()} disabled={busy}>
            Undo
          </Button>
        </div>
      )}
      {brands === null && !error && (
        <p className="flex items-center gap-2 text-sm text-text-muted">
          <Equalizer />
          <span>Loading brands…</span>
        </p>
      )}
      {brands && brands.length === 0 && <p className="text-sm text-text-muted">No brands yet. A brand appears once a series has one.</p>}
      {brands && brands.length > 0 && visible.length === 0 && (
        <p className="text-sm text-text-muted">
          {logoFilter === 'missing' ? 'Every brand has a logo.' : `No brand matches "${query}".`}
        </p>
      )}
      {visible.length > 0 && (
        <ManageList
          items={rows}
          total={sorted.length}
          page={pageNow}
          onPage={(p) => {
            setPage(p);
            window.scrollTo({ top: 0 });
          }}
          noun={{ one: 'brand', many: 'brands' }}
          letters={letters}
          grouped={sort === 'az' || sort === 'za'}
          renderRow={({ b }) => (
            <Ledger.Row edge="none" className="flex-col items-stretch gap-2 p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium text-text">{b.name}</span>
                <span className="text-xs text-text-muted">
                  {b.organizationIds.length > 0 ? b.organizationIds.map((id) => orgName.get(id) ?? 'Organization').join(', ') : 'No organization'}
                </span>
              </div>
              {b.aliases.length > 0 && <p className="text-xs text-text-faint">Also known as {b.aliases.join(', ')}</p>}
              <p className="font-mono text-xs tabular-nums text-text-muted">
                {b.seriesCount} series · {b.editionCount} {b.editionCount === 1 ? 'edition' : 'editions'}
              </p>
              {b.series.length > 0 && (
                <BrandSeriesList
                  brand={b}
                  open={unfolded.has(b.id)}
                  onToggle={() =>
                    setUnfolded((prev) => {
                      const next = new Set(prev);
                      if (next.has(b.id)) next.delete(b.id);
                      else next.add(b.id);
                      return next;
                    })
                  }
                />
              )}
              <LogoUploadPanel
                scope="brand"
                name={b.name}
                ownLogo={{
                  key: b.logoKey,
                  width: b.logoWidth,
                  height: b.logoHeight,
                  treatment: b.logoTreatment,
                }}
                onUpload={async (payload) => {
                  const res = await canonicalApi.uploadBrandLogo(b.id, payload);
                  setNotice({ text: `Updated logo for ${b.name}.`, undoId: res.historyId });
                  await load();
                }}
                onRemove={async () => {
                  const res = await canonicalApi.removeBrandLogo(b.id);
                  setNotice({ text: `Removed logo from ${b.name}.`, undoId: res.historyId });
                  await load();
                }}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => { setEditing({ id: b.id, mode: 'rename' }); setDraft(b.name); }} disabled={busy}>
                  Rename
                </Button>
                <Button onClick={() => { setEditing({ id: b.id, mode: 'merge' }); setDraft(''); }} disabled={busy || (brands?.length ?? 0) < 2}>
                  Merge into another brand
                </Button>
              </div>
              {/* Organizers: several per brand (docs/specs/multi-organizer-brands.md). Each add or remove is one undoable change. */}
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`Organizers of ${b.name}`}>
                <span className="text-xs text-text-muted">Organizers:</span>
                {b.organizationIds.map((id) => {
                  const name = orgName.get(id) ?? 'Organization';
                  return (
                    <Pill key={id} tone="accent">
                      {name}
                      <button
                        type="button"
                        aria-label={`Remove organizer ${name} from ${b.name}`}
                        disabled={busy}
                        className="inline-flex min-h-6 min-w-6 items-center justify-center text-text-muted hover:text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                        onClick={() =>
                          void run(`Removed ${name} from ${b.name}.`, () =>
                            brandsApi.setOrganizations(b.id, b.organizationIds.filter((x) => x !== id)),
                          )
                        }
                      >
                        <X className="h-3 w-3" aria-hidden />
                      </button>
                    </Pill>
                  );
                })}
                <select
                  aria-label={`Add an organizer to ${b.name}`}
                  className={field}
                  value=""
                  disabled={busy}
                  onChange={(e) => {
                    const id = e.target.value;
                    if (!id) return;
                    const name = orgName.get(id) ?? 'Organization';
                    void run(`Added ${name} to ${b.name}.`, () => brandsApi.setOrganizations(b.id, [...b.organizationIds, id]));
                  }}
                >
                  <option value="">{b.organizationIds.length > 0 ? 'Add another organizer…' : 'Add an organizer…'}</option>
                  {organizations
                    .filter((o) => !b.organizationIds.includes(o.id))
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                </select>
              </div>
              {/* Curating / founding canonical artists (docs/specs/event-taxonomy-and-hierarchy.md §1). */}
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`Curating artists of ${b.name}`}>
                <span className="text-xs text-text-muted">Curating artists:</span>
                {(b.artistKeys ?? []).map((key) => {
                  const aUrl = canonicalArtistUrl(key);
                  const displayName = artistLookup.labelOf(key);
                  return (
                    <Pill key={key} tone="neutral">
                      <a href={aUrl} onClick={(ev) => openEditionLink(ev, aUrl)} className="text-accent hover:underline">
                        {displayName}
                      </a>
                      <button
                        type="button"
                        aria-label={`Remove artist ${displayName} from ${b.name}`}
                        disabled={busy}
                        className="inline-flex min-h-6 min-w-6 items-center justify-center text-text-muted hover:text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                        onClick={() =>
                          void run(`Removed ${displayName} from ${b.name}.`, () =>
                            brandsApi.setArtists(b.id, (b.artistKeys ?? []).filter((x) => x !== key)),
                          )
                        }
                      >
                        <X className="h-3 w-3" aria-hidden />
                      </button>
                    </Pill>
                  );
                })}
                <form
                  className="inline-flex items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const raw = (artistDraftByBrand[b.id] ?? '').trim();
                    const nextKey = artistLookup.keyOf(raw);
                    if (!nextKey || busy) return;
                    setArtistDraftByBrand((prev) => ({ ...prev, [b.id]: '' }));
                    void run(`Added ${artistLookup.labelOf(nextKey)} to ${b.name}.`, () =>
                      brandsApi.setArtists(b.id, [...(b.artistKeys ?? []), nextKey]),
                    );
                  }}
                >
                  <SuggestInput
                    aria-label={`Add a curating artist to ${b.name}`}
                    placeholder="Add artist…"
                    className={`${field} w-44`}
                    value={artistDraftByBrand[b.id] ?? ''}
                    suggestions={artistLookup.names}
                    disabled={busy}
                    onChange={(e) => setArtistDraftByBrand((prev) => ({ ...prev, [b.id]: e.target.value }))}
                    onPick={(picked) => {
                      const nextKey = artistLookup.keyOf(picked);
                      if (!nextKey || busy) return;
                      setArtistDraftByBrand((prev) => ({ ...prev, [b.id]: '' }));
                      void run(`Added ${artistLookup.labelOf(nextKey)} to ${b.name}.`, () =>
                        brandsApi.setArtists(b.id, [...(b.artistKeys ?? []), nextKey]),
                      );
                    }}
                  />
                  {(artistDraftByBrand[b.id] ?? '').trim() && (
                    <Button type="submit" disabled={busy}>
                      Add
                    </Button>
                  )}
                </form>
              </div>
              {editing?.id === b.id && editing.mode === 'rename' && (
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(`Renamed to ${draft.trim()}.`, () => brandsApi.rename(b.id, draft));
                  }}
                >
                  <input aria-label="New brand name" className={field} value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={80} />
                  <Button variant="primary" type="submit" disabled={busy || !draft.trim()}>
                    Save name
                  </Button>
                  <Button onClick={() => setEditing(null)}>Cancel</Button>
                </form>
              )}
              {editing?.id === b.id && editing.mode === 'merge' && (
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const target = (brands ?? []).find((x) => x.id === draft);
                    if (!target) return;
                    void run(`Merged ${b.name} into ${target.name}.`, () => brandsApi.merge(b.id, target.id));
                  }}
                >
                  <select aria-label="Brand to keep" className={field} value={draft} onChange={(e) => setDraft(e.target.value)}>
                    <option value="">Pick the brand to keep</option>
                    {(brands ?? [])
                      .filter((x) => x.id !== b.id)
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                  </select>
                  <Button variant="primary" type="submit" disabled={busy || !draft}>
                    Merge
                  </Button>
                  <Button onClick={() => setEditing(null)}>Cancel</Button>
                </form>
              )}
            </Ledger.Row>
          )}
        />
      )}
    </section>
  );
};
