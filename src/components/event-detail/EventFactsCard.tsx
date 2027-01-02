import React, { useMemo, useState } from 'react';
import {
  Calendar,
  CalendarRange,
  ChevronDown,
  CloudSun,
  ExternalLink,
  FolderCog,
  Globe,
  Layers,
  ListFilter,
  MapPin,
  Search,
  Sparkles,
  Tag,
  Ticket,
  Type,
  Users,
} from 'lucide-react';
import {
  canonicalApi,
  Edition,
  EventPatch,
  LoggedEvent,
} from '../../services/lineupApi';
import { editionUrl, isModifiedClick, rememberManageSearch } from '../../services/manageNav';
import { formatsOf, isGuessedFormat, pastCompanionNames, weekendLabel, weatherLine, whenLabel } from '../../services/format';
import { eventScale, KIND_LABELS, lineupFacts } from '../../server/events/scale';
import { placeForVenue } from '../../services/venuePlace';
import { emptyPlaceFields, type VenueLocation } from '../../server/canon/venueLocation';
import { isSampleMode } from '../../services/sampleMode';
import { eventTitle, seriesList, seriesOffers, sharedSeriesName } from '../../services/series';
import { FormatPicker } from '../FormatPicker';
import { BadgeRow } from '../ui/BadgeRow';
import { formatLabel, HOUSE_RULES, settingOf, SETTING_LABELS } from '../../shared/formats';
import { usePlaceAutofill } from '../PlaceFields';
import { buildPastPlaces, cityPickPatch } from '../../services/placeAutofill';
import { EventTitle } from '../EventTitle';
import { rememberSection, sectionOpen } from '../../services/sectionMemory';
import type { ManageTarget } from '../ManageView';
import { IconButton } from '../ui/IconButton';
import { Segmented } from '../ui/Segmented';
import { ReadList, ReadRow } from '../ui/ReadRow';
import { priceLabel, usdHint } from '../../services/money';
import { useFx } from '../useFx';
import { badgesFor } from '../../services/badges';
import type { AttendanceState } from '../../server/events/attendance';
import type { InferenceField } from '../../server/lineup/types';
import {
  card,
  cardTitle,
  ChipInput,
  DateAddMenu,
  DayChecks,
  Field,
  infoFor,
  InferredValue,
  inferredText,
  manageLinks,
  NotesReadRow,
  pastValues,
  type InferredView,
} from './shared';

const text = (v: string) => (v.trim() ? v.trim() : null);

export interface EditionFactsListProps {
  event: LoggedEvent;
  others: LoggedEvent[];
  events: LoggedEvent[];
  edition: Edition | null;
  inferred: Partial<Record<InferenceField, InferredView>>;
  sharedVenues: string[];
  days: string[];
  state: AttendanceState;
  showWeekend: boolean;
  dateAdds: Array<{ label: string; onPick: () => void }>;
  flashing: string[];
  openRow: string | null;
  setOpenRow: (row: string | null) => void;
  busy: string | null;
  weatherNote: string | null;
  onLookUpWeather: () => void;
  onSave: (patch: EventPatch) => Promise<boolean>;
  onVerifyInferred: (inferenceId: string) => Promise<void>;
  onConfirmMissed: () => void;
}

export const EditionFactsList: React.FC<EditionFactsListProps> = ({
  event,
  others,
  events,
  edition,
  inferred,
  sharedVenues,
  days,
  state,
  showWeekend,
  dateAdds,
  flashing,
  openRow,
  setOpenRow,
  busy,
  weatherNote,
  onLookUpWeather,
  onSave,
  onVerifyInferred,
  onConfirmMissed,
}) => {
  const [venueChoices, setVenueChoices] = useState<VenueLocation[]>([]);
  const pastVenues = pastValues(others, 'venue');
  const venueNames = [...new Set([...sharedVenues, ...pastVenues])];
  const { places: pastPlaces, cities: pastCities } = useMemo(() => buildPastPlaces(others), [others]);
  const { setCityQuery, citySuggestions, mapOffer } = usePlaceAutofill({
    city: event.city,
    region: event.region,
    country: event.country,
    pastCities,
    guessDelayMs: 0,
  });
  const saveCity = (v: string) => onSave(cityPickPatch(text(v), pastPlaces, event.country));

  const worked = eventScale({ ...event, kind: undefined }, edition ? lineupFacts(edition) : undefined);
  const details = event.details;
  const weatherDay = event.endDate ?? event.startDate;
  const canLookUpWeather = Boolean(weatherDay && event.city && weatherDay < new Date().toISOString().slice(0, 10));

  return (
    <>
      <ReadList>
        <ReadRow
          icon={Type}
          label="Event"
          value={event.name}
          emptyText="Not set"
          flash={flashing.includes('name')}
          open={openRow === 'name'}
          onOpenChange={(o) => setOpenRow(o ? 'name' : null)}
          editor={() => <Field label="Event" field="name" value={event.name} onSave={(v) => onSave({ name: v })} />}
          {...infoFor({
            notes: [
              event.overrides && 'name' in event.overrides ? 'Overridden by you.' : null,
              event.input && event.input !== event.name ? `You typed: “${event.input}”` : null,
            ],
          })}
        />

        <ReadRow
          icon={Layers}
          label="Series"
          value={event.series}
          emptyText="Not set"
          flash={flashing.includes('series')}
          open={openRow === 'series'}
          onOpenChange={(o) => setOpenRow(o ? 'series' : null)}
          editor={() => (
            <Field
              label="Series"
              field="series"
              value={event.series}
              placeholder="Festival or tour it's one year of, e.g. EDC Las Vegas"
              suggestions={seriesOffers(event, others, sharedSeriesName(edition))}
              saveOnLeave
              onSave={(v) => onSave({ series: text(v), ...(text(v) ? {} : { weekend: null }) })}
            />
          )}
          {...infoFor({
            notes: [
              event.overrides && 'series' in event.overrides ? 'Overridden by you.' : null,
              event.series || eventTitle(event) !== event.name ? (
                <>
                  Shows as “<EventTitle event={event} />”
                  {(() => {
                    const n = seriesList(events).find((g) => g.name === event.series)?.events.length ?? 1;
                    return n > 1 ? `. ${n} editions in your log.` : '.';
                  })()}
                </>
              ) : null,
            ],
          })}
        />

        {/* Most festivals have one weekend, so this row shows only when the edition has several weekends, one is
            picked, or you open it from the Date row's "+". */}
        {showWeekend && (
          <ReadRow id="weekend-row" icon={CalendarRange} label="Weekend" alwaysOpen>
            <div className="flex flex-wrap items-center gap-1.5">
              <Segmented
                label="Weekend"
                compact
                value={event.weekend != null ? String(event.weekend) : ''}
                onChange={(n) => void onSave({ weekend: Number(n) })}
                options={(edition?.weekends && edition.weekends.length > 1
                  ? edition.weekends.map((w) => ({ n: w.weekend, label: weekendLabel(w, 'WK') }))
                  : [1, 2].map((n) => ({ n, label: `WK${n}` }))
                ).map(({ n, label }) => ({ value: String(n), label }))}
              />
              {event.weekend != null && (
                <button type="button" onClick={() => void onSave({ weekend: null })} className="min-h-11 px-2 text-xs text-text-muted hover:text-text sm:min-h-8">
                  Clear
                </button>
              )}
            </div>
          </ReadRow>
        )}

        <ReadRow
          icon={Calendar}
          label="Date"
          mono
          alwaysOpen={days.length > 0}
          value={event.startDate ? undefined : inferred.startDate ? <InferredValue parts={[{ text: inferredText(inferred.startDate, 'date'), inferred: true }]} /> : undefined}
          emptyText="Not known yet"
          {...infoFor({
            source: event.sources.startDate ?? event.sources.endDate,
            inferred: [
              !event.startDate && inferred.startDate && { inferred: inferred.startDate, field: 'Date' },
              !event.endDate && inferred.endDate && { inferred: inferred.endDate, field: 'Last day' },
            ],
            onAct: onVerifyInferred,
            notes: [days.length > 0 && (state === 'went' || state === 'missed') ? "Untick a day you missed. Unticking the only day marks the event as one you didn't go to." : null],
          })}
          flash={flashing.includes('startDate') || flashing.includes('endDate')}
          open={openRow === 'date'}
          onOpenChange={(o) => setOpenRow(o ? 'date' : null)}
          action={<DateAddMenu options={dateAdds} />}
          editor={() => (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Field
                label="Date"
                field="startDate"
                type="date"
                value={event.startDate}
                source={event.sources.startDate}
                onInferredAct={onVerifyInferred}
                inferred={inferred.startDate}
                onSave={(v) => onSave({ startDate: text(v) })}
              />
              {event.startDate && (
                <Field
                  label="Last day, if more than one"
                  field="endDate"
                  type="date"
                  value={event.endDate ?? event.startDate}
                  min={event.startDate}
                  source={event.endDate ? event.sources.endDate : undefined}
                  onInferredAct={onVerifyInferred}
                  inferred={inferred.endDate}
                  onSave={(v) => onSave({ endDate: v && v !== event.startDate ? v : null })}
                />
              )}
            </div>
          )}
        >
          <DayChecks
            days={days}
            attended={event.daysAttended}
            checkable={state === 'went' || state === 'missed'}
            missed={state === 'missed'}
            onChange={(daysAttended) => onSave({ daysAttended })}
            onWent={(daysAttended) => onSave({ attendance: null, daysAttended })}
            onNoneLeft={onConfirmMissed}
            onOpenDate={() => setOpenRow('date')}
          />
        </ReadRow>

        {!event.startDate && (
          <ReadRow
            icon={Calendar}
            label="Year"
            mono
            value={event.year ? String(event.year) : undefined}
            emptyText="Not known yet"
            flash={flashing.includes('year')}
            open={openRow === 'year'}
            onOpenChange={(o) => setOpenRow(o ? 'year' : null)}
            editor={() => <Field label="Year, if that's all you know" field="year" type="number" value={event.year} placeholder="2024" onSave={(v) => onSave({ year: v ? Number(v) : null })} />}
          />
        )}

        <ReadRow
          icon={MapPin}
          label="Venue"
          value={event.venue || (inferred.venue ? <InferredValue parts={[{ text: inferredText(inferred.venue, 'text'), inferred: true }]} /> : undefined)}
          {...infoFor({ source: event.sources.venue, inferred: [!event.venue && inferred.venue && { inferred: inferred.venue, field: 'Venue' }], onAct: onVerifyInferred })}
          emptyText="Not known yet"
          flash={flashing.includes('venue')}
          open={openRow === 'venue'}
          onOpenChange={(o) => setOpenRow(o ? 'venue' : null)}
          editor={() => (
            <Field
              label="Venue"
              field="venue"
              value={event.venue}
              source={event.sources.venue}
              onInferredAct={onVerifyInferred}
              inferred={inferred.venue}
              suggestions={venueNames}
              onSave={async (v) => {
                const venue = text(v);
                setVenueChoices([]);
                let patch: Partial<Record<'city' | 'region' | 'country', string>> = {};
                const own = venue ? placeForVenue(others, venue) : undefined;
                if (own) patch = emptyPlaceFields(event, own);
                else if (venue && (!event.city || !event.region || !event.country) && !isSampleMode()) {
                  try {
                    const found = await canonicalApi.venueLocation(venue);
                    if (found.kind === 'one') patch = emptyPlaceFields(event, found.location);
                    else if (found.kind === 'several') setVenueChoices(found.choices.filter((c) => Object.keys(emptyPlaceFields(event, c)).length));
                  } catch {
                    // No lookup: the venue is saved alone, as before.
                  }
                }
                return onSave({ venue, ...patch });
              }}
            />
          )}
          below={
            venueChoices.length > 0 ? (
              <div className="space-y-1">
                {venueChoices.map((c) => (
                  <button
                    key={[c.city, c.region, c.country].join('|')}
                    type="button"
                    onClick={() => {
                      setVenueChoices([]);
                      void onSave(emptyPlaceFields(event, c));
                    }}
                    className="block text-left text-xs text-accent hover:underline"
                  >
                    Use “{[c.city, c.region, c.country].filter(Boolean).join(', ')}” from venue records
                  </button>
                ))}
              </div>
            ) : undefined
          }
        />

        <ReadRow
          icon={Globe}
          label="Place"
          value={(() => {
            const parts = (['city', 'region', 'country'] as const).flatMap((f) =>
              event[f] ? [{ text: event[f]!, inferred: false }] : inferred[f] ? [{ text: inferredText(inferred[f]!, 'text'), inferred: true }] : [],
            );
            return parts.length ? <InferredValue parts={parts} /> : undefined;
          })()}
          {...infoFor({
            source: event.sources.city ?? event.sources.region ?? event.sources.country,
            inferred: ([['city', 'City'], ['region', 'State'], ['country', 'Country']] as const).map(([f, field]) => !event[f] && inferred[f] && { inferred: inferred[f]!, field }),
            onAct: onVerifyInferred,
          })}
          emptyText="Not known yet"
          flash={flashing.includes('city') || flashing.includes('region') || flashing.includes('country')}
          open={openRow === 'place'}
          onOpenChange={(o) => setOpenRow(o ? 'place' : null)}
          editor={() => (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Field
                label="City"
                field="city"
                value={event.city}
                placeholder="City"
                source={event.sources.city}
                onInferredAct={onVerifyInferred}
                inferred={inferred.city}
                suggestions={citySuggestions}
                onType={setCityQuery}
                onSave={(v) => saveCity(v)}
              />
              <Field
                label="State"
                field="region"
                value={event.region}
                placeholder="NV, or the region"
                source={event.sources.region}
                onInferredAct={onVerifyInferred}
                inferred={inferred.region}
                offer={
                  mapOffer
                    ? { value: mapOffer.value, from: mapOffer.from, onUse: () => void onSave(mapOffer.patch) }
                    : undefined
                }
                onSave={(v) => onSave({ region: text(v) })}
              />
              <Field
                label="Country"
                field="country"
                value={event.country}
                source={event.sources.country}
                onInferredAct={onVerifyInferred}
                inferred={inferred.country}
                onSave={(v) => onSave({ country: text(v) })}
              />
            </div>
          )}
          below={
            mapOffer ? (
              <div className="space-y-1">
                <button
                  type="button"
                  onClick={() => void onSave(mapOffer.patch)}
                  className="block w-full truncate text-left text-[11px] text-accent hover:underline"
                >
                  Use “{mapOffer.value}” from {mapOffer.from}
                </button>
              </div>
            ) : undefined
          }
        />

        <ReadRow
          icon={ListFilter}
          label="Type"
          alwaysOpen
          {...infoFor({
            notes: [
              !event.kind && worked.kind
                ? worked.by === 'series'
                  ? `${worked.kind === 'festival' ? 'From the festival series' : 'From the tour series'}. Pick one to change it.`
                  : 'Worked out from the lineup. Pick one to change it.'
                : null,
            ],
          })}
        >
          {/* One control in two halves: you pick Festival or Concert. Until you pick, the worked-out type is lit. */}
          <Segmented
            label="Type"
            value={(event.kind ?? worked.kind ?? '') as 'festival' | 'concert'}
            options={(['festival', 'concert'] as const).map((k) => ({ value: k, label: KIND_LABELS[k] }))}
            onChange={(k) => void onSave({ kind: k })}
            compact
            className="flex-nowrap!"
          />
        </ReadRow>

        <ReadRow
          icon={CloudSun}
          label="Weather"
          value={
            event.weather
              ? event.weather.days
                  .map((d) => `${event.weather!.days.length > 1 ? (whenLabel({ startDate: d.date }) ?? d.date) + ': ' : ''}${weatherLine(d) || 'No reading'}`)
                  .join(' · ')
              : undefined
          }
          emptyText="Not known yet"
          {...(event.weather
            ? {
                info: (
                  <a href={event.weather.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-text hover:text-accent hover:underline">
                    <CloudSun className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> Via Open-Meteo <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                  </a>
                ),
                infoLabel: 'Where this came from',
              }
            : {})}
          action={
            canLookUpWeather ? (
              <IconButton
                icon={Search}
                label={busy === 'weather' ? 'Looking up the weather…' : 'Look up the weather'}
                busy={busy === 'weather'}
                disabled={busy === 'weather'}
                onClick={onLookUpWeather}
                className="disabled:cursor-default disabled:opacity-60"
              />
            ) : undefined
          }
          below={weatherNote ? <p className="text-xs text-text-muted">{weatherNote}</p> : undefined}
        />
      </ReadList>

      {details.status === 'none' && <p className="text-xs text-text-muted">No listing found. It's saved as you typed it.</p>}
      {details.status === 'needs_date' && <p className="text-xs text-warn">Add when it was (a year is enough), then look again.</p>}
      {details.status === 'off' && <p className="text-xs text-text-muted">No event source is set up, so details are as you typed them.</p>}
    </>
  );
};

export interface YourNightCardProps {
  event: LoggedEvent;
  others: LoggedEvent[];
  events: LoggedEvent[];
  canManageEdition: boolean;
  onManage?: (target: ManageTarget) => void;
  flashing: string[];
  openRow: string | null;
  setOpenRow: (row: string | null) => void;
  formatBusy: boolean;
  formatNote: string | null;
  onSaveFormat: (body: { format?: string | null; houseRules?: string[] }) => Promise<void>;
  onSave: (patch: EventPatch) => Promise<boolean>;
}

export const YourNightCard: React.FC<YourNightCardProps> = ({
  event,
  others,
  events,
  canManageEdition,
  onManage,
  flashing,
  openRow,
  setOpenRow,
  formatBusy,
  formatNote,
  onSaveFormat,
  onSave,
}) => {
  const [notesOpen] = useState(() => sectionOpen('notes', true));
  const fx = useFx([event]);
  const pastCompanions = useMemo(() => pastCompanionNames(others), [others]);
  const badges = useMemo(() => {
    const list = events.some((e) => e.id === event.id) ? events.map((e) => (e.id === event.id ? event : e)) : [...events, event];
    return badgesFor(list, { today: new Date().toISOString().slice(0, 10) }).get(event.id) ?? [];
  }, [events, event]);

  const formatShown = [
    formatLabel(event.editionFormat ?? event.format),
    ...(event.editionHouseRules ?? []).map((k) => HOUSE_RULES.find((r) => r.key === k)?.label).filter(Boolean),
  ]
    .filter(Boolean)
    .join(' · ');
  const setting = settingOf(event.editionFormat, event.venueSetting);
  const formatGuessed = isGuessedFormat(event.editionFormatReason);

  return (
    <details
      id="your-notes"
      open={notesOpen}
      onToggle={(e) => rememberSection('notes', e.currentTarget.open)}
      className={`group ${card}`}
    >
      <summary className={`${cardTitle} flex cursor-pointer list-none items-center justify-between gap-2`}>
        <span className="flex-1">Your night</span>
        <ChevronDown className="h-4 w-4 text-text-muted transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>

      <ReadList>
        <ReadRow
          icon={Users}
          label="Went with"
          value={event.peopleLocked ? '🔒 Vault locked' : event.companions.length ? event.companions.join(', ') : undefined}
          emptyText="Add who you went with"
          disabled={Boolean(event.peopleLocked)}
          flash={flashing.includes('companions')}
          open={openRow === 'companions'}
          onOpenChange={(o) => setOpenRow(o ? 'companions' : null)}
          editor={() => (
            <ChipInput
              items={event.companions}
              placeholder="Add a name"
              past={pastCompanions}
              label="Add who you went with"
              onChange={(companions) => onSave({ companions })}
            />
          )}
        />

        <ReadRow
          icon={Tag}
          label="Format"
          value={
            formatShown || setting ? (
              <span
                className={`inline-flex items-center gap-1${formatGuessed ? ' italic text-text-muted' : ''}`}
                title={formatGuessed ? `Inferred: ${event.editionFormatReason?.reason}` : undefined}
              >
                {formatGuessed && <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />}
                <span>{[formatShown, setting ? SETTING_LABELS[setting] : ''].filter(Boolean).join(' · ')}</span>
                {formatGuessed && <span className="sr-only"> (Inferred)</span>}
              </span>
            ) : undefined
          }
          emptyText={event.editionId ? 'Add format' : 'Link this event to set a Format'}
          flash={flashing.includes('format')}
          open={openRow === 'format'}
          onOpenChange={(o) => setOpenRow(o ? 'format' : null)}
          editor={() =>
            event.editionId ? (
              <div className="space-y-1.5">
                <FormatPicker
                  format={event.editionFormat}
                  houseRules={event.editionHouseRules ?? []}
                  busy={formatBusy}
                  onFormat={(format) => void onSaveFormat({ format })}
                  onHouseRules={(houseRules) => void onSaveFormat({ houseRules })}
                />
                {event.editionFormatReason && (
                  <p className="text-xs text-text-muted">
                    {formatGuessed ? 'Inferred: ' : 'Why: '}
                    {event.editionFormatReason.reason}
                    {formatGuessed && event.editionFormatReason.inputs?.length ? ` (from ${event.editionFormatReason.inputs.join('; ')})` : ''}
                    {event.editionFormatReason.quote ? ` ("${event.editionFormatReason.quote}")` : ''}
                  </p>
                )}
                {formatsOf(event.format).length > 0 && (
                  <p className="text-xs text-text-muted">Your old note: {formatsOf(event.format).join(', ')}</p>
                )}
                {formatNote && <p className="text-xs text-text-muted" role="status">{formatNote}</p>}
              </div>
            ) : (
              <p className="text-sm text-text-muted">Format is shared on the event's edition. Link this event to an edition first.</p>
            )
          }
        />

        <ReadRow
          icon={Ticket}
          label="Ticket price"
          mono
          value={
            event.ticketPrice == null
              ? undefined
              : event.ticketCurrency
                ? [priceLabel(event.ticketPrice, event.ticketCurrency), usdHint(event.ticketPrice, event.ticketCurrency, fx)].filter(Boolean).join(' ')
                : String(event.ticketPrice)
          }
          emptyText="Add ticket price"
          {...infoFor({ source: event.sources.ticketPrice })}
          flash={flashing.includes('ticketPrice')}
          open={openRow === 'ticketPrice'}
          onOpenChange={(o) => setOpenRow(o ? 'ticketPrice' : null)}
          editor={() => (
            <Field
              label={event.ticketCurrency ? `Ticket price (${event.ticketCurrency})` : 'Ticket price'}
              field="ticketPrice"
              type="number"
              value={event.ticketPrice}
              source={event.sources.ticketPrice}
              onSave={(v) => onSave({ ticketPrice: v ? Number(v) : null })}
              className="w-36"
            />
          )}
        />

        <NotesReadRow
          stored={event.notes}
          flash={flashing.includes('notes')}
          open={openRow === 'notes'}
          onOpenChange={(o) => setOpenRow(o ? 'notes' : null)}
          onSave={(v) => onSave({ notes: v })}
        />
      </ReadList>

      {(() => {
        const tourBadge = badges.find((b) => b.id === 'tour_multi_stop' && b.count && b.total);
        if (!tourBadge && badges.length === 0) return null;
        const seriesFilterUrl = tourBadge?.series
          ? `${window.location.pathname}?view=table&series=${encodeURIComponent(tourBadge.series)}`
          : null;
        return (
          <div className="space-y-2 pt-1">
            {tourBadge && (
              <p className="text-xs text-text-muted">
                {seriesFilterUrl ? (
                  <a href={seriesFilterUrl} className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
                    {`Stop ${tourBadge.count} of ${tourBadge.total}${tourBadge.series ? ` on ${tourBadge.series}` : ''}`}
                  </a>
                ) : (
                  <span>{`Stop ${tourBadge.count} of ${tourBadge.total}`}</span>
                )}
              </p>
            )}
            {badges.length > 0 && <BadgeRow badges={badges} />}
          </div>
        );
      })()}

      {(() => {
        const links = onManage ? manageLinks(event) : [];
        if (canManageEdition && event.editionId) {
          return (
            <div className="border-t border-line pt-3">
              <a
                href={editionUrl(event.editionId)}
                onClick={(e) => {
                  if (isModifiedClick(e)) return;
                  e.preventDefault();
                  const url = editionUrl(event.editionId!);
                  window.history.pushState({ fromManageList: false }, '', url);
                  rememberManageSearch(new URL(url, window.location.origin).search);
                  window.dispatchEvent(new PopStateEvent('popstate'));
                }}
                className="inline-flex items-center gap-1.5 text-xs text-text-muted hover:text-accent hover:underline"
              >
                <FolderCog className="h-3.5 w-3.5" aria-hidden="true" />
                Edit on every event in Manage
              </a>
            </div>
          );
        }
        if (onManage && links.length > 0) {
          return (
            <div className="border-t border-line pt-3">
              <button
                type="button"
                onClick={() => onManage(links[0].target)}
                className="inline-flex items-center gap-1.5 text-xs text-text-muted hover:text-accent hover:underline"
              >
                <FolderCog className="h-3.5 w-3.5" aria-hidden="true" />
                Edit on every event in Manage
              </button>
            </div>
          );
        }
        return null;
      })()}
    </details>
  );
};
