import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface TooltipPlacement {
  side: 'top' | 'bottom';
  shiftX: number;
}

const DEFAULT_PLACEMENT: TooltipPlacement = { side: 'top', shiftX: 0 };

// Keeps a tooltip bubble inside the given bounds: flips below when there is no room above,
// and shifts horizontally when centered placement would clip past the left or right edge.
export function computeTooltipPlacement(
  trigger: Rect,
  bubble: { width: number; height: number },
  bounds: Rect,
  pad = 8,
  gap = 4,
): TooltipPlacement {
  const minTop = bounds.top + pad;
  const maxBottom = bounds.bottom - pad;
  const minLeft = bounds.left + pad;
  const maxRight = bounds.right - pad;

  const spaceAbove = trigger.top - gap - minTop;
  const spaceBelow = maxBottom - (trigger.bottom + gap);
  const side: 'top' | 'bottom' =
    spaceAbove >= bubble.height ? 'top' : spaceBelow > spaceAbove ? 'bottom' : 'top';

  const centerX = (trigger.left + trigger.right) / 2;
  const availableWidth = maxRight - minLeft;
  let shiftX = 0;
  if (bubble.width >= availableWidth) {
    shiftX = (minLeft + maxRight) / 2 - centerX;
  } else {
    const rawLeft = centerX - bubble.width / 2;
    const rawRight = centerX + bubble.width / 2;
    if (rawRight > maxRight) shiftX = maxRight - rawRight;
    else if (rawLeft < minLeft) shiftX = minLeft - rawLeft;
  }

  return { side, shiftX };
}

interface Props {
  label: string;
  children: ReactNode;
  className?: string;
}

// A short name that appears on hover or keyboard focus. The control it wraps keeps its own accessible name,
// so the bubble is hidden from screen readers to avoid reading the name twice. On a touch screen, a tap shows it for a moment.
// Automatically flips below the trigger near the top edge and clamps horizontally inside the viewport or enclosing modal.
export function Tooltip({ label, children, className = '' }: Props) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [tapped, setTapped] = useState(false);
  const [placement, setPlacement] = useState<TooltipPlacement>(DEFAULT_PLACEMENT);
  const boxRef = useRef<HTMLSpanElement>(null);
  const bubbleRef = useRef<HTMLSpanElement>(null);
  const tapTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(tapTimer.current), []);

  const open = hovered || focused || tapped;

  useLayoutEffect(() => {
    if (!open || !boxRef.current || !bubbleRef.current) {
      setPlacement(DEFAULT_PLACEMENT);
      return;
    }
    const trigger = boxRef.current.getBoundingClientRect();
    const bubble = bubbleRef.current.getBoundingClientRect();
    const modal = boxRef.current.closest('[aria-modal="true"]');
    const modalRect = modal?.getBoundingClientRect();
    const bounds: Rect = modalRect
      ? {
          left: Math.max(0, modalRect.left),
          right: Math.min(window.innerWidth, modalRect.right),
          top: Math.max(0, modalRect.top),
          bottom: Math.min(window.innerHeight, modalRect.bottom),
        }
      : { left: 0, right: window.innerWidth, top: 0, bottom: window.innerHeight };

    // Intersect any clipping/scrolling ancestor (e.g. TableView's overflow-auto container)
    // so tooltips in sticky headers flip inside the scroll box instead of clipping off its edge.
    const clips = (overflow: string) => /(auto|scroll|hidden|clip)/.test(overflow);
    let parent = boxRef.current.parentElement;
    while (parent && parent !== document.body && parent !== document.documentElement) {
      const style = window.getComputedStyle(parent);
      const clipsX = clips(style.overflowX);
      const clipsY = clips(style.overflowY);
      if (clipsX || clipsY) {
        const rect = parent.getBoundingClientRect();
        if (clipsX) {
          bounds.left = Math.max(bounds.left, rect.left);
          bounds.right = Math.min(bounds.right, rect.right);
        }
        if (clipsY) {
          bounds.top = Math.max(bounds.top, rect.top);
          bounds.bottom = Math.min(bounds.bottom, rect.bottom);
        }
      }
      if (parent === modal) break;
      parent = parent.parentElement;
    }

    setPlacement(computeTooltipPlacement(trigger, { width: bubble.width, height: bubble.height }, bounds));
  }, [open, label]);

  const posClass = placement.side === 'bottom' ? 'top-full mt-1' : 'bottom-full mb-1';

  return (
    <span
      ref={boxRef}
      className={`group relative inline-flex ${className}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      onPointerDown={(e) => {
        if (e.pointerType !== 'touch') return;
        window.clearTimeout(tapTimer.current);
        setTapped(true);
        tapTimer.current = window.setTimeout(() => setTapped(false), 1500);
      }}
    >
      {children}
      <span
        ref={bubbleRef}
        aria-hidden="true"
        style={placement.shiftX ? { marginLeft: `${placement.shiftX}px` } : undefined}
        className={`pointer-events-none absolute left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-control border border-line-strong bg-surface-3 px-2 py-1 text-xs text-text shadow-lg ${posClass} ${open ? 'block' : 'hidden'}`}
      >
        {label}
      </span>
    </span>
  );
}
