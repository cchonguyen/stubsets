import React, { useCallback, useState } from 'react';
import { MapPin, Plus } from 'lucide-react';
import { entitiesApi } from '../../services/lineupApi';
import { norm } from '../../services/listImport';
import type { Entity, HistoryEntry } from '../../server/entities/types';
import { usePlaceAutofill } from '../PlaceFields';
import { Button } from '../ui/Button';
import { Equalizer } from '../ui/Equalizer';

const control =
  'min-h-11 sm:min-h-9 w-full rounded-control border border-line-strong bg-surface-1 px-2.5 py-1.5 text-sm text-text placeholder:text-text-faint focus:border-accent focus:outline-none';

const placeLabel = (e: Entity): string =>
  [e.attrs.city ?? e.name, e.attrs.region, e.attrs.country].filter(Boolean).join(', ');

// Shared hook for creating a place record in Manage (from the Places tab or a
// venue's Place section). When `reuseExistingOnConflict` is true, a 409
// conflict resolves to the existing place's ID so a venue can link it directly.
export function usePlaceCreate() {
  const [busy, setBusy] = useState(false);

  const createPlace = useCallback(
    async (
      raw: string,
      opts: { reuseExistingOnConflict?: boolean } = {},
    ): Promise<{ id: string; entity?: Entity; entry: HistoryEntry | null }> => {
      setBusy(true);
      try {
        const { entity, entry } = await entitiesApi.createPlace(raw);
        return { id: entity.id, entity, entry };
      } catch (err) {
        const existingId = (err as { conflict?: { id?: string } }).conflict?.id;
        if (opts.reuseExistingOnConflict && existingId) {
          return { id: existingId, entry: null };
        }
        throw err;
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  return { createPlace, busy };
}

interface PlacePickerProps {
  places: Entity[];
  placeholder: string;
  label: string;
  showAddButton?: boolean;
  busy?: boolean;
  disabled?: boolean;
  onPick: (place: Entity) => void;
  onCreate: (raw: string) => void;
}

export const PlacePicker: React.FC<PlacePickerProps> = ({
  places,
  placeholder,
  label,
  showAddButton = false,
  busy = false,
  disabled = false,
  onPick,
  onCreate,
}) => {
  const [q, setQ] = useState('');
  const { setCityQuery, foundCities } = usePlaceAutofill({ pastCities: [], enabled: !disabled });
  const key = norm(q);
  const shown = key ? places.filter((o) => norm(placeLabel(o)).includes(key)).slice(0, 8) : [];
  const existingKeys = new Set(
    places.flatMap((o) => [
      norm(placeLabel(o)),
      norm([o.attrs.city ?? o.name, o.attrs.region].filter(Boolean).join(', ')),
    ]),
  );
  const mapMatches = key ? foundCities.filter((c) => !existingKeys.has(norm(c))).slice(0, 6) : [];
  const exact = key ? places.some((o) => norm(placeLabel(o)) === key) : false;
  const trimmed = q.trim();
  const canCreate = Boolean(key && !exact);

  const submitCreate = (raw = trimmed) => {
    if (!raw || disabled) return;
    setQ('');
    setCityQuery('');
    onCreate(raw);
  };

  return (
    <div className="space-y-1">
      <form
        className={showAddButton ? 'flex gap-2' : undefined}
        onSubmit={(e) => {
          e.preventDefault();
          if (showAddButton) {
            if (trimmed) submitCreate();
          } else if (canCreate && shown.length === 0 && mapMatches.length === 0) {
            submitCreate();
          }
        }}
      >
        <input
          className={control}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setCityQuery(e.target.value);
          }}
          placeholder={placeholder}
          aria-label={label}
          disabled={disabled}
        />
        {showAddButton && (
          <Button
            variant="primary"
            type="submit"
            disabled={!trimmed || disabled}
            className="min-h-11 shrink-0 sm:min-h-9"
          >
            {busy ? <Equalizer size="sm" /> : <Plus className="h-3.5 w-3.5" />} Add
          </Button>
        )}
      </form>
      {(shown.length > 0 || mapMatches.length > 0 || (canCreate && !showAddButton)) && (
        <ul className="rounded-card border border-line bg-surface-1">
          {shown.map((o) => (
            <li key={o.id}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  setQ('');
                  setCityQuery('');
                  onPick(o);
                }}
                className="min-h-11 w-full px-2.5 py-1.5 text-left text-sm text-text hover:bg-surface-2 disabled:opacity-50 sm:min-h-9"
              >
                {placeLabel(o)}
              </button>
            </li>
          ))}
          {mapMatches.map((c) => (
            <li key={`map:${c}`}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => submitCreate(c)}
                className="flex min-h-11 w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-sm text-text hover:bg-surface-2 disabled:opacity-50 sm:min-h-9"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                  <span className="truncate">{c}</span>
                </span>
                <span className="shrink-0 text-xs text-text-muted">from map</span>
              </button>
            </li>
          ))}
          {canCreate && !showAddButton && (
            <li>
              <button
                type="button"
                disabled={disabled}
                onClick={() => submitCreate()}
                className="flex min-h-11 w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-sm text-accent hover:bg-surface-2 disabled:opacity-50 sm:min-h-9"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" /> Add “{trimmed}”
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
};
