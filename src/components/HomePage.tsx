import React from 'react';
import { PosterHeading } from './ui/PosterHeading';
import { PostIt } from './ui/PostIt';
import { ArrowUpRight, Mail, Search, Ticket } from 'lucide-react';
import { CaptureBar } from './CaptureBar';
import { PAGE_ICON } from './pageIcons';
import { Page, Section, SECTIONS, STRIP_BLURB, STRIP_LABELS, StripTab, stripTabsFor } from '../services/nav';
import { LoggedEvent } from '../services/lineupApi';
import { EmailCard } from './EmailCard';
import { FeatureTiles } from './FeatureTiles';
import { YearTile } from './YearTile';
import { Ticket as TicketCard, TicketEventLine, TicketHeadline, TicketKicker, TicketSmallLine, StubBarcode, StubShortDate } from './ui/Ticket';
import { FORMAT_GROUP_COLOR, FormatPictograph } from './ui/ConcertIcons';
import { formatGroupOf } from '../shared/formats';
import type { YearReview } from '../services/stats';
import { barcodeBars, shortDate, ticketLines, type TicketAct } from '../services/ticket';
import { placeLabel, whenLabel } from '../services/format';
import { NameList } from './ui/NameList';

interface HomePageProps {
  canManage: boolean;
  eventCount: number;
  cityCount: number;
  artistCount: number;
  yearReview: YearReview | null;
  yearCities: number;
  yearMonths: number[]; // shows per month this year, Jan to Dec
  lastShow: LoggedEvent | null;
  onThisDay: LoggedEvent | null;
  today: string; // YYYY-MM-DD
  onOpenEvent: (id: string) => void;
  needs: { confirm: number; email: number; researching: number };
  emailCheck: boolean;
  onCaptured: (event: LoggedEvent) => void;
  onImport: () => void;
  onReviewEmail: () => void;
  onOpenSummary: () => void;
  onOpenTimeline: () => void;
  onOpen: (page: Page) => void;
}

// What each page is for, in one friendly line.

// The page links are post-its (docs/specs/landing-look.md): tilts repeat in this order, tones alternate per section.
const LINK_TILTS = [-1, 1.25, 0.75, -1.25, -0.5, 1];
const LINK_TONES: Record<Section, readonly ['paper' | 'second' | 'accent', 'paper' | 'second' | 'accent']> = {
  library: ['paper', 'second'],
  explore: ['accent', 'paper'],
  share: ['second', 'accent'],
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// A small ticket for one show on Home. Only the name, acts (with stored roles), date and place.
function SmallShowTicket({
  event,
  kicker,
  onOpen,
}: {
  event: LoggedEvent;
  kicker: string;
  onOpen: (id: string) => void;
}) {
  const acts: TicketAct[] = event.seen.map((s) => ({ name: s.name, role: s.role }));
  const lines = ticketLines(event.name, acts);
  const parts = shortDate(event);
  const where = [whenLabel(event), placeLabel(event)].filter(Boolean).join(' · ');
  const group = formatGroupOf(event.editionFormat);
  const body = (
    <>
      <div className="flex items-center gap-1.5">
        {group && (
          <span style={{ color: FORMAT_GROUP_COLOR[group] }} className="shrink-0">
            <FormatPictograph group={group} size={12} />
          </span>
        )}
        <TicketKicker items={[kicker]} />
      </div>
      <TicketHeadline names={lines.big} />
      {lines.showEventLine && <TicketEventLine>{event.name}</TicketEventLine>}
      {(lines.small.length > 0 || lines.moreHeadliners > 0) && (
        <TicketSmallLine>
          <NameList names={lines.small} />
          {lines.small.length > 0 && lines.moreHeadliners > 0 && ' · '}
          {lines.moreHeadliners > 0 && `+${lines.moreHeadliners} more`}
        </TicketSmallLine>
      )}
      {where && <TicketSmallLine>{where}</TicketSmallLine>}
    </>
  );
  const stub = (
    <div className="flex h-full flex-col justify-between gap-3">
      {parts && <StubShortDate parts={parts} />}
      <StubBarcode bars={barcodeBars(event.id)} height={28} />
    </div>
  );
  return (
    <div className="group relative transition-transform hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:transform-none">
      <TicketCard layout="columns" size="small" label={`Ticket for ${event.name}`} body={body} stub={stub} />
      <button
        type="button"
        onClick={() => onOpen(event.id)}
        className="absolute inset-0 rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <span className="sr-only">Open {event.name}</span>
      </button>
    </div>
  );
}

// The landing page: the add box, what needs you, and one card per page.
export const HomePage: React.FC<HomePageProps> = ({
  canManage,
  eventCount,
  cityCount,
  artistCount,
  yearReview,
  yearCities,
  yearMonths,
  lastShow,
  onThisDay,
  today,
  onOpenEvent,
  needs,
  emailCheck,
  onCaptured,
  onImport,
  onReviewEmail,
  onOpenSummary,
  onOpenTimeline,
  onOpen,
}) => {
  const yearsAgo = onThisDay ? Number(today.slice(0, 4)) - Number(onThisDay.startDate!.slice(0, 4)) : 0;
  const empty = eventCount === 0;
  const live = (t: StripTab): { n: number; unit: string } | null => {
    if (t === 'summary') return { n: eventCount, unit: eventCount === 1 ? 'event' : 'events' };
    if (t === 'journey') return { n: cityCount, unit: cityCount === 1 ? 'city' : 'cities' };
    if (t === 'artists') return { n: artistCount, unit: artistCount === 1 ? 'artist' : 'artists' };
    return null;
  };
  const alerts = [
    needs.confirm > 0 && { key: 'confirm', count: needs.confirm, label: needs.confirm === 1 ? 'show to confirm' : 'shows to confirm', icon: Ticket, onClick: onOpenSummary },
    needs.email > 0 && { key: 'email', count: needs.email, label: needs.email === 1 ? 'ticket email to review' : 'ticket emails to review', icon: Mail, onClick: onReviewEmail },
    needs.researching > 0 && { key: 'research', count: needs.researching, label: needs.researching === 1 ? 'lineup researching' : 'lineups researching', icon: Search, onClick: onOpenSummary },
  ].filter((a): a is { key: string; count: number; label: string; icon: typeof Ticket; onClick: () => void } => Boolean(a));
  const totalNeeds = alerts.reduce((sum, a) => sum + a.count, 0);

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="space-y-1.5">
          <PosterHeading as={1} size="xl" second={empty ? 'the last show you remember' : 'In one place.'}>
            {empty ? 'Start with' : 'Every show you\u2019ve ever been to.'}
          </PosterHeading>
          <p className="text-sm text-text-muted">
            Type one line about a show. StubSets finds the date, the venue and who played, and shows you where every detail came from.
          </p>
        </div>
        <CaptureBar
          onCaptured={onCaptured}
          label={empty ? 'A name is enough. You can add the rest later.' : undefined}
        />
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <button onClick={onImport} className="inline-flex min-h-11 items-center font-medium text-accent hover:underline sm:min-h-9">
            Import a list
          </button>
          {!empty && (
            <span className="font-mono text-[10px] uppercase tracking-widest text-text-faint">
              Your live archive
            </span>
          )}
        </div>
      </section>

      {!empty && (
        <dl
          aria-label="Archive pulse"
          className="grid grid-cols-3 divide-x divide-line rounded-card border border-line bg-surface-1"
        >
          {[
            { key: 'shows', label: 'Shows', value: eventCount, unit: eventCount === 1 ? 'event' : 'events', accent: false, onClick: () => onOpen('table') },
            { key: 'artists', label: 'Artists', value: artistCount, unit: artistCount === 1 ? 'act seen' : 'acts seen', accent: false, onClick: () => onOpen('artists') },
            { key: 'cities', label: 'Cities', value: cityCount, unit: cityCount === 1 ? 'place' : 'places', accent: true, onClick: () => onOpen('map') },
          ].map((stat) => (
            <button
              key={stat.key}
              type="button"
              onClick={stat.onClick}
              className="group flex flex-col justify-between px-3.5 py-3 text-left transition-colors hover:bg-row-hover motion-reduce:transition-none"
            >
              <dt className="flex items-center justify-between gap-1 font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">
                <span>{stat.label}</span>
                <ArrowUpRight className="h-3 w-3 opacity-0 transition-opacity group-hover:opacity-100 motion-reduce:transition-none" aria-hidden="true" />
              </dt>
              <dd className="mt-1 flex flex-wrap items-baseline gap-x-1.5">
                <span className={`poster-head text-3xl leading-none tabular-nums sm:text-4xl ${stat.accent ? 'text-second' : 'text-text group-hover:text-accent'}`}>
                  {stat.value.toLocaleString()}
                </span>
                <span className="hidden font-mono text-[10px] text-text-muted sm:inline">{stat.unit}</span>
              </dd>
            </button>
          ))}
        </dl>
      )}

      {emailCheck && <EmailCard waiting={needs.email} onCheck={onReviewEmail} />}

      {yearReview && <YearTile review={yearReview} cities={yearCities} months={yearMonths} onOpen={() => onOpen('stats')} />}

      {(lastShow || onThisDay) && (
        <div className={`grid gap-3 ${lastShow && onThisDay ? 'sm:grid-cols-2' : ''}`}>
          {lastShow && <SmallShowTicket event={lastShow} kicker="Last show" onOpen={onOpenEvent} />}
          {onThisDay && (
            <SmallShowTicket
              event={onThisDay}
              kicker={`On this day · ${yearsAgo === 1 ? '1 year ago' : `${yearsAgo} years ago`}`}
              onOpen={onOpenEvent}
            />
          )}
        </div>
      )}

      <FeatureTiles onOpen={onOpen} onImport={onImport} />

      {alerts.length > 0 && (
        <section
          className="space-y-3 rounded-card border border-line border-l-2 bg-surface-1 p-4"
          style={{ borderLeftColor: 'var(--la-warn)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="poster-head text-xl text-text">Needs you</h2>
            <span className="rounded-control bg-warn px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-on-warn tabular-nums">
              {plural(totalNeeds, 'item', 'items')}
            </span>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            {alerts.map((a) => {
              const Icon = a.icon;
              return (
                <button
                  key={a.key}
                  type="button"
                  onClick={a.onClick}
                  className="group flex min-h-12 items-center gap-3 rounded-card border border-line bg-surface-2 px-3 py-2.5 text-left transition-colors hover:bg-row-hover motion-reduce:transition-none"
                >
                  <Icon className="h-4 w-4 shrink-0 text-warn" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="poster-head block text-2xl leading-none tabular-nums text-text group-hover:text-accent">
                      {a.count}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-text-muted">{a.label}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {(Object.keys(SECTIONS) as Section[]).map((section) => (
        <section key={section} className="space-y-3">
          <div className="flex items-center gap-3">
            <PosterHeading size="md">{SECTIONS[section].label}</PosterHeading>
            <span className="h-px flex-1 bg-line" aria-hidden="true" />
          </div>
          <div className={`grid gap-5 pt-2 sm:grid-cols-2 ${empty ? 'opacity-60' : ''}`}>
            {stripTabsFor(section, { canManage }).map((t, i) => {
              const Icon = PAGE_ICON[t === 'journey' ? 'map' : t];
              const count = live(t);
              return (
                <PostIt
                  key={t}
                  onClick={() => (t === 'journey' ? onOpenTimeline() : onOpen(t))}
                  tilt={LINK_TILTS[i % LINK_TILTS.length]}
                  tone={LINK_TONES[section][i % 2]}
                  delay={i * 0.06}
                  className="h-full"
                >
                  <span className="flex items-center gap-4">
                    <span aria-hidden="true" className="postit-icon flex h-11 w-11 shrink-0 items-center justify-center">
                      <Icon className="h-7 w-7" strokeWidth={2} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="poster-head block text-2xl">{STRIP_LABELS[t]}</span>
                      <span className="mt-0.5 block text-sm">{STRIP_BLURB[t]}</span>
                    </span>
                    {count && (
                      <span className="shrink-0 text-right">
                        <span className="poster-head block text-4xl tabular-nums">{count.n}</span>
                        <span className="block font-mono text-xs">{count.unit}</span>
                      </span>
                    )}
                  </span>
                </PostIt>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
};
