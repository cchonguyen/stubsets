import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Equalizer } from '../ui/Equalizer';
import { HintPill } from '../ui/HintPill';

// Shared action chip and collapsible card wrapper for Data health sections.
export const healthChip =
  'inline-flex min-h-11 sm:min-h-9 items-center gap-1 rounded-full bg-neutral-soft px-2.5 py-1 text-xs text-text hover:bg-accent-tint disabled:opacity-40';

interface HealthSectionProps {
  id?: string;
  title: string;
  description?: string;
  /** Number of items needing attention; null while loading. */
  count: number | null;
  /** Override whether the card starts expanded. Defaults to open when count > 0. */
  defaultOpen?: boolean;
  /** Hide the entire card when empty (used when the parent groups zero-count checks into "All clear"). */
  hideWhenEmpty?: boolean;
  /** Optional message shown inside when count === 0 and expanded. */
  emptyText?: string;
  /** Optional actions rendered inside the body even when count === 0. */
  footer?: React.ReactNode;
  children?: React.ReactNode;
}

export const HealthSection: React.FC<HealthSectionProps> = ({
  id,
  title,
  description,
  count,
  defaultOpen,
  hideWhenEmpty = false,
  emptyText = 'None.',
  footer,
  children,
}) => {
  const [manualOpen, setManualOpen] = useState<boolean | null>(defaultOpen ?? null);
  const open = manualOpen ?? (count !== null && count > 0);

  // If the user explicitly passed defaultOpen later or count flips back to 0 without manual override,
  // keep the derived behavior clean.
  useEffect(() => {
    if (defaultOpen !== undefined) setManualOpen(defaultOpen);
  }, [defaultOpen]);

  if (hideWhenEmpty && count === 0) return null;

  const isLoading = count === null;
  const pillTone = isLoading ? 'busy' : count > 0 ? 'needs' : 'done';
  const pillLabel = isLoading ? 'Checking' : count > 0 ? `${count}` : 'All clear';

  return (
    <section
      id={id}
      className="overflow-hidden rounded-card border border-line bg-surface-1"
      aria-label={title}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setManualOpen(!open)}
        className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-surface-2 sm:min-h-10"
      >
        {open ? (
          <ChevronDown className="h-4 w-4 shrink-0 text-text-muted" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-4 w-4 shrink-0 text-text-muted" aria-hidden="true" />
        )}
        <span className="text-xs font-bold uppercase tracking-wide text-text">{title}</span>
        <span className="ml-auto flex items-center gap-2">
          {isLoading ? (
            <span role="status" aria-label={`Loading ${title}`} className="inline-flex items-center text-text-muted">
              <Equalizer size="sm" />
            </span>
          ) : (
            <HintPill tone={pillTone}>{pillLabel}</HintPill>
          )}
        </span>
      </button>
      {open && (
        <div className="space-y-2.5 border-t border-line px-3 py-3">
          {description && <p className="text-xs text-text-muted">{description}</p>}
          {isLoading ? (
            <span role="status" aria-label={`Loading ${title}`} className="inline-flex items-center text-text-muted">
              <Equalizer />
            </span>
          ) : count === 0 ? (
            <p className="text-sm text-text-muted">{emptyText}</p>
          ) : (
            children
          )}
          {footer}
        </div>
      )}
    </section>
  );
};
