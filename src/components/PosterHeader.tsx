import { Check, ChevronRight, Sparkles, Tag } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { LoggedEvent, SeenAct, EventKind } from '../server/events/types';
import type { LogoTreatment } from '../server/lineup/types';
import type { AttendanceState } from '../server/events/attendance';
import type { TicketFacts as ImportedFacts } from '../server/events/email/ticketFacts';
import type { InferredBilling } from '../server/canon/inferredBilling';
import { KIND_LABELS } from '../server/events/scale';
import { formatOf, isGuessedFormat } from '../services/format';
import { admitCount, barcodeBars, shortDate, shorthand, stubPieces, stubSentence, ticketLines, type StubPiece, type TicketAct } from '../services/ticket';
import type { Gap } from '../services/table';
import { Ticket, TicketEventLine, TicketHeadline, TicketSmallLine, StubAdmit, StubBarcode, StubCode, StubKV, StubSentence, StubSerial, StubShortDate, StubStamp } from './ui/Ticket';
import { GAP_LABEL, gapQuestion } from '../services/poster';
import { Button } from './ui/Button';
import { PostIt } from './ui/PostIt';
import { NameList } from './ui/NameList';
import { Segmented } from './ui/Segmented';
import { PhotoLayer } from './ui/PhotoBanner';
import { FestivalLogoMark } from './FestivalLogoMark';
import { isSampleMode } from '../services/sampleMode';
import { priceLabel, usdHint } from '../services/money';
import { useFx } from './useFx';

export type TearState = 'idle' | 'tearing' | 'torn';

const WIDE = '(min-width: 640px)';

// Columns from 640px, rows on phones. Reads matchMedia so one ticket is rendered (no duplicate ids).
function useWide(): boolean {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(WIDE).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE);
    const onChange = () => setWide(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return wide;
}

const money = (n: number): string =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);

interface Props {
  title: string;
  dateLine: string; // The date as written, or "" when there is none.
  placeLine: string; // Venue and place on one line, or "".
  kind?: EventKind; // Your choice, or the one worked out in code. Absent when not known.
  event: LoggedEvent;
  state: AttendanceState;
  seen: SeenAct[];
  inferredBilling?: Record<string, InferredBilling>; // Inferred roles, shown with the "Inferred" label in the lineup.
  facts: ImportedFacts | null; // Seller, order and tickets from the ticket email, owner only.
  showNumber: number | null; // Your place among the shows you went to, when counted.
  tear: TearState;
  onWhoSaw: () => void; // Opens the Who you saw section.
  // Large photo of the act the show is named after (docs/specs/artist-photo-showcase.md §4), or none.
  photoUrl?: string;
  // Low-res monochrome portrait for the top-right ticket stub, mirroring photoUrl.
  stubPhotoUrl?: string;
  // Optional resolved festival logo (Series override ?? Brand default). Ignored on concerts and in sample mode.
  festivalLogo?: {
    key: string;
    width?: number | null;
    height?: number | null;
    treatment?: LogoTreatment | null;
    alt?: string;
  } | null;
}

// The top of the event detail: a true ticket. The body has the kicker, the big line (rules in src/services/ticket.ts),
// the date and the place. The stub end has only the pieces the event has, in the order docs/archive/ticket-stub.md gives.
export function PosterHeader({ title, dateLine, placeLine, kind, event, state, seen, inferredBilling = {}, facts, showNumber, tear, onWhoSaw, photoUrl, stubPhotoUrl, festivalLogo }: Props) {
  const wide = useWide();
  const [photoFailed, setPhotoFailed] = useState(false);
  const [stubPhotoFailed, setStubPhotoFailed] = useState(false);
  useEffect(() => setPhotoFailed(false), [photoUrl]);
  useEffect(() => setStubPhotoFailed(false), [stubPhotoUrl]);
  const fx = useFx([event]);
  const isFestival =
    kind === 'festival' ||
    event.editionFormat === 'festival' ||
    event.editionFormat === 'camping_festival';
  const blockArtistPortrait = isFestival || Boolean(event.seriesBrand);
  const photo = !blockArtistPortrait && photoUrl && !photoFailed ? photoUrl : undefined;
  const stubPhoto = !blockArtistPortrait && stubPhotoUrl && !stubPhotoFailed ? stubPhotoUrl : undefined;
  const resolvedFestivalLogo =
    isFestival && !isSampleMode()
      ? festivalLogo !== undefined
        ? festivalLogo
        : event.logoKey
          ? {
              key: event.logoKey,
              width: event.logoWidth ?? null,
              height: event.logoHeight ?? null,
              treatment: event.logoTreatment ?? 'full_color',
              alt: `${event.seriesBrand || title} logo`,
            }
          : null
      : null;
  const lines = ticketLines(
    title,
    seen.map((s): TicketAct => ({
      ...(s.role ? { name: s.name, role: s.role } : { name: s.name, role: inferredBilling[s.key]?.role, inferred: Boolean(inferredBilling[s.key]) }),
      ...(s.guests?.length ? { guests: s.guests.map((g) => g.name) } : {}),
    })),
    {
      kind,
      format: event.editionFormat,
      seriesBrand: event.seriesBrand,
      seriesQualifier: event.seriesQualifier,
      seriesArtistKeys: event.seriesArtistKeys,
      editionArtistKeys: event.editionArtistKeys,
    },
  );
  const formatName = formatOf(event);
  const year = event.startDate?.match(/^\d{4}/)?.[0] ?? (event.year !== undefined ? String(event.year) : undefined);
  const kindLabel = kind ? KIND_LABELS[kind] : '';
  const kindDuplicatesFormat = Boolean(formatName && kindLabel && formatName.trim().toLowerCase() === kindLabel.trim().toLowerCase());
  const kicker = [kindDuplicatesFormat ? '' : kindLabel, year ?? ''].filter(Boolean);
  const moreText =
    lines.moreHeadliners > 0 ? `and ${lines.moreHeadliners} more ${lines.moreHeadliners === 1 ? 'headliner' : 'headliners'}` : '';
  const smallText =
    lines.small.length > 0 || moreText ? (
      <>
        <NameList names={lines.small} />
        {lines.small.length > 0 && moreText ? ', ' : ''}
        {moreText}
      </>
    ) : null;

  const parts = shortDate(event);
  const admit = event.peopleLocked ? Number.NaN : admitCount(event.companions);
  const factItems: Array<{ k: string; v: string }> = [];
  if (event.ticketPrice != null) {
    const hint = usdHint(event.ticketPrice, event.ticketCurrency, fx);
    factItems.push({ k: 'PRICE', v: event.ticketCurrency ? `${priceLabel(event.ticketPrice, event.ticketCurrency)}${hint ? ` (${hint})` : ''}` : money(event.ticketPrice) });
  }
  if (facts?.orderLast4) factItems.push({ k: 'ORDER', v: `…${facts.orderLast4}` });
  if (facts?.seller) factItems.push({ k: 'SELLER', v: facts.seller });
  if (facts?.tickets != null) factItems.push({ k: 'TICKETS', v: String(facts.tickets) });

  // Room on the stub: five pieces in columns, five in rows. Pieces are cut from the end, so the Went stamp
  // shows before the show number and the shorthand.
  const room = 5;
  const pieces: StubPiece[] = stubPieces(
    { shortDate: parts !== null, ticketFacts: factItems.length > 0, went: state === 'went', showNumber: showNumber !== null },
    room,
  ).filter((p) => p !== 'admit' || !event.peopleLocked);

  const piece = (p: StubPiece) => {
    switch (p) {
      case 'admit':
        return <StubAdmit n={admit} big />;
      case 'shortDate':
        return parts ? <StubShortDate parts={parts} /> : null;
      case 'barcode':
        return <StubBarcode bars={barcodeBars(event.id)} height={wide ? 34 : 28} />;
      case 'ticketFacts':
        return <StubKV items={factItems} />;
      case 'went':
        return <StubStamp lines={['WENT']} />;
      case 'showNumber':
        return showNumber !== null ? <StubSerial text={`No. ${showNumber}`} /> : null;
      case 'shorthand':
        return <StubCode text={shorthand(title)} />;
    }
  };

  const sentence = stubSentence({
    admit,
    price: event.ticketPrice ?? undefined,
    currency: event.ticketCurrency,
    went: state === 'went' && dateLine ? dateLine : undefined,
  });

  // The photo sits in the ticket body's right part, behind the text (the ticket is isolated; at z -1, after the paper ::before in tree order, it paints
  // above its paper and below its words). Columns: up to the stub. Rows: the body area above the stub.
  const photoLayer = photo ? (
    <PhotoLayer
      src={photo}
      tone="duotone"
      narrow={!wide}
      onError={() => setPhotoFailed(true)}
      className="absolute z-[-1] opacity-90 [:root[data-theme=light]_&]:opacity-60"
      style={
        wide
          ? { top: 0, bottom: 0, right: 'var(--ticket-stub-w)', width: '42%' }
          : { top: 0, right: 0, width: '62%', height: 'var(--notch-y, 60%)' }
      }
    />
  ) : null;

  const festivalWatermark = resolvedFestivalLogo ? (
    <div
      className="ticket-festival-watermark"
      data-festival-watermark="true"
      data-watermark-treatment={resolvedFestivalLogo.treatment ?? 'full_color'}
      aria-hidden="true"
      style={
        wide
          ? { top: 0, bottom: 0, right: 'var(--ticket-stub-w)', width: '42%' }
          : { top: 0, right: 0, width: '58%', height: 'var(--notch-y, 60%)' }
      }
    >
      <FestivalLogoMark
        logoKey={resolvedFestivalLogo.key}
        width={resolvedFestivalLogo.width}
        height={resolvedFestivalLogo.height}
        treatment={resolvedFestivalLogo.treatment}
        variant="1024"
        alt=""
        decorative
        className="ticket-festival-watermark-mark"
      />
    </div>
  ) : null;

  const formatInferred = isGuessedFormat(event.editionFormatReason);
  const formatReason = event.editionFormatReason?.reason;
  const formatLabelText = formatName
    ? formatInferred
      ? `Inferred format: ${formatName}${formatReason ? ` — ${formatReason}` : ''}`
      : `Format: ${formatName}`
    : undefined;

  const body = (
    <>
      {photoLayer}
      {festivalWatermark}
      {(formatName || kicker.length > 0) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] tracking-[0.16em] text-text-muted uppercase">
          {formatName && (
            <span
              data-format-badge={formatInferred ? 'inferred' : 'explicit'}
              title={formatLabelText}
              aria-label={formatLabelText}
              className={`inline-flex items-center gap-1 border border-perf px-1.5 py-0.5 leading-none${formatInferred ? ' italic' : ''}`}
            >
              {formatInferred ? (
                <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
              ) : (
                <Tag className="h-3 w-3 shrink-0" aria-hidden="true" />
              )}
              <span>{formatName}</span>
            </span>
          )}
          {kicker.length > 0 && <span>{kicker.join(' · ')}</span>}
        </div>
      )}
      <TicketHeadline names={lines.big} />
      {lines.showEventLine && <TicketEventLine>{lines.eventLine ?? title}</TicketEventLine>}
      {smallText && <TicketSmallLine>{smallText}</TicketSmallLine>}
      {lines.askWhoSaw && (
        <button
          type="button"
          onClick={onWhoSaw}
          className="min-h-11 self-start text-sm font-semibold text-accent hover:underline sm:min-h-9"
        >
          Who did you see? ›
        </button>
      )}
      {dateLine && <TicketSmallLine>{dateLine}</TicketSmallLine>}
      {placeLine && <TicketSmallLine>{placeLine}</TicketSmallLine>}
    </>
  );

  const stubMedia = stubPhoto ? (
    <div className="ticket-stub-media" data-stub-portrait="true" aria-hidden="true">
      <img
        src={stubPhoto}
        alt=""
        decoding="async"
        className="ticket-stub-portrait"
        onError={() => setStubPhotoFailed(true)}
      />
    </div>
  ) : resolvedFestivalLogo ? (
    <div className="ticket-stub-media ticket-stub-media--logo" data-stub-logo="true">
      <FestivalLogoMark
        logoKey={resolvedFestivalLogo.key}
        width={resolvedFestivalLogo.width}
        height={resolvedFestivalLogo.height}
        treatment={resolvedFestivalLogo.treatment}
        variant="512"
        alt={resolvedFestivalLogo.alt ?? `${title} logo`}
        className="ticket-stub-logo"
      />
    </div>
  ) : null;

  const stub = (
    <>
      {wide ? (
        <div className="flex h-full flex-col justify-between gap-3">
          {pieces.length > 0 ? (
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0">{piece(pieces[0])}</div>
              {stubMedia}
            </div>
          ) : (
            stubMedia && <div className="flex justify-end">{stubMedia}</div>
          )}
          {pieces.slice(1).map((p) => (
            <div key={p} className="flex min-w-0">
              {piece(p)}
            </div>
          ))}
        </div>
      ) : (
        <div className="flex w-full flex-wrap items-center gap-x-5 gap-y-3">
          {pieces.map((p) => (
            <div key={p} className="flex min-w-0">
              {piece(p)}
            </div>
          ))}
          {stubMedia && <div className="ml-auto self-start">{stubMedia}</div>}
        </div>
      )}
      {sentence && <StubSentence text={sentence} />}
    </>
  );

  return (
    <header className="poster-bg border-b border-line-strong px-5 pt-6 pb-5">
      <h2 className="sr-only">{title}</h2>
      <Ticket
        layout={wide ? 'columns' : 'rows'}
        size="hero"
        label={`Ticket for ${title}`}
        body={body}
        stub={stub}
        tearing={tear === 'tearing'}
        torn={tear === 'torn'}
        className={photo || resolvedFestivalLogo ? 'isolate' : ''}
      />
    </header>
  );
}

interface StripProps {
  gaps: Gap[];
  current: Gap | null; // The gap being asked about; its question shows in the strip.
  needsWeekend?: boolean;
  onPick: (gap: Gap) => void;
  onNext: () => void;
}

// What the event still needs, on one line: the count, a chip per gap (the one being asked about is lit) and Next.
// Nothing left reads "All filled in".
export function ThingsLeft({ gaps, current, needsWeekend, onPick, onNext }: StripProps) {
  if (gaps.length === 0) {
    return (
      <PostIt className="!p-2.5">
        <p className="flex items-center gap-1.5 text-sm font-semibold">
          <Check className="h-4 w-4 text-[color:var(--la-postit-ink)]" aria-hidden="true" /> All filled in
        </p>
      </PostIt>
    );
  }
  return (
    <section aria-label="Still to fill in" className="flex flex-wrap items-center gap-2 rounded-card border border-line bg-accent-tint px-3 py-2">
      <p className="text-sm font-semibold text-text">
        {gaps.length} {gaps.length === 1 ? 'thing' : 'things'} left
      </p>
      <span className="text-text-faint" aria-hidden="true">
        ·
      </span>
      <Segmented
        label="Things left"
        compact
        value={current ?? ''}
        onChange={(g) => onPick(g as typeof gaps[number])}
        options={gaps.map((g) => ({ value: g, label: GAP_LABEL[g] }))}
      />
      {current && <span className="min-w-0 text-sm text-text">{gapQuestion(current, { needsWeekend })}</span>}
      <span className="grow" />
      <Button variant="primary" onClick={onNext} className="min-h-11 gap-0.5 sm:min-h-9">
        Next <ChevronRight className="h-4 w-4" aria-hidden="true" />
      </Button>
    </section>
  );
}
