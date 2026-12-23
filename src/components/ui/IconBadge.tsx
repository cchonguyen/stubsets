import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { Tooltip } from './Tooltip';

export type IconBadgeTone = 'accent' | 'good' | 'neutral' | 'warn';

const TONE: Record<IconBadgeTone, string> = {
  accent: 'bg-accent-tint text-accent',
  good: 'bg-good-soft text-good',
  neutral: 'bg-surface-3 text-text-muted',
  warn: 'bg-warn-soft text-warn',
};

interface IconBadgeProps {
  icon: LucideIcon;
  label: string; // Shown inline when expanded.
  tooltip?: string; // Shown on hover when compact (defaults to label).
  tone?: IconBadgeTone;
  expanded?: boolean;
  onClick?: (e: React.MouseEvent) => void;
}

// Compact icon with a hover tooltip that expands into an icon + text badge when
// expanded is true. Keeps dense tables scannable while letting users reveal all labels.
export const IconBadge: React.FC<IconBadgeProps> = ({
  icon: Icon,
  label,
  tooltip,
  tone = 'neutral',
  expanded = false,
  onClick,
}) => {
  const tip = tooltip ?? label;
  const base = `inline-flex shrink-0 items-center rounded-control text-[11px] leading-none transition-colors ${TONE[tone]} ${
    expanded ? 'h-[22px] gap-1 px-1.5 font-medium' : 'h-[22px] w-[22px] justify-center'
  } ${onClick ? 'cursor-pointer hover:brightness-95' : ''}`;

  const content = (
    <>
      <Icon className="h-3 w-3 shrink-0" strokeWidth={2} aria-hidden="true" />
      {expanded && <span className="max-w-[10rem] truncate">{label}</span>}
    </>
  );

  const node = onClick ? (
    <span
      role="button"
      tabIndex={0}
      aria-label={tip}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick(e as unknown as React.MouseEvent);
        }
      }}
      className={base}
    >
      {content}
    </span>
  ) : (
    <span aria-label={tip} className={base}>
      {content}
    </span>
  );

  return expanded ? node : <Tooltip label={tip}>{node}</Tooltip>;
};
