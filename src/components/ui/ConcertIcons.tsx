import React from 'react';
import type { FormatGroup, Setting } from '../../shared/formats';
import type { HabitBadgeId } from '../../services/stats';

// Shared concert-native vector pictographs used across Agenda, Stats > Patterns,
// and other visual surfaces. Every icon inherits currentColor so dark/light
// themes and all 5 accents stay in sync.

export const FORMAT_GROUP_COLOR: Record<FormatGroup, string> = {
  shows: 'var(--la-accent)',
  nightlife: 'var(--la-second)',
  outdoor: 'var(--la-good)',
  special: 'var(--la-warn)',
};

export const FormatPictograph: React.FC<{ group: FormatGroup | 'unset'; size?: number; className?: string }> = ({
  group,
  size = 14,
  className = '',
}) => {
  if (group === 'shows') {
    // Festival tent / stage canopy
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className={className}>
        <path d="M8 2L1.5 13.5h4.2L8 8.8l2.3 4.7h4.2L8 2z" />
      </svg>
    );
  }
  if (group === 'nightlife') {
    // Vinyl / turntable disc
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className={className}>
        <path
          fillRule="evenodd"
          d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zm0 4.3a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4z"
        />
        <circle cx="8" cy="8" r="0.9" />
      </svg>
    );
  }
  if (group === 'outdoor') {
    // Blazing outdoor sun
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className={className}>
        <circle cx="8" cy="8" r="3.4" />
        <path
          d="M8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6L13 13M13 3l-1.4 1.4M4.4 11.6L3 13"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (group === 'special') {
    // 4-point sparkle star
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className={className}>
        <path d="M8 1l1.9 5.1L15 8l-5.1 1.9L8 15l-1.9-5.1L1 8l5.1-1.9L8 1z" />
      </svg>
    );
  }
  // Unset: dashed ticket stub outline
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeDasharray="2.5 1.8"
      aria-hidden="true"
      className={className}
    >
      <rect x="2" y="3.5" width="12" height="9" rx="1" />
    </svg>
  );
};

// Architectural line-art scenes for Setting split (Indoor / Outdoor / Rooftop / On water).
export const SettingSceneSvg: React.FC<{ setting: Setting; className?: string }> = ({
  setting,
  className = 'h-8 w-10',
}) => {
  if (setting === 'indoor') {
    return (
      <svg viewBox="0 0 40 30" className={className} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 10L20 3l17 7" />
        <path d="M6 10v16h28V10" />
        <path d="M13 10l-3 12h6l-3-12z" fill="currentColor" opacity="0.22" stroke="none" />
        <path d="M27 10l-3 12h6l-3-12z" fill="currentColor" opacity="0.22" stroke="none" />
        <line x1="12" y1="26" x2="28" y2="26" strokeWidth="2.2" />
      </svg>
    );
  }
  if (setting === 'outdoor') {
    return (
      <svg viewBox="0 0 40 30" className={className} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="31" cy="7" r="2.5" fill="currentColor" opacity="0.35" />
        <path d="M8 8l1 2 2 1-2 1-1 2-1-2-2-1 2-1z" fill="currentColor" stroke="none" />
        <path d="M13 25V12h14v13" />
        <path d="M13 15h14" />
        <path d="M2 25c6-4 11-2 18 0s12 2 18-2" />
      </svg>
    );
  }
  if (setting === 'rooftop') {
    return (
      <svg viewBox="0 0 40 30" className={className} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 26V14h6v12M13 26V7h8v19M24 26V11h6v15M32 26V16h5v10" />
        <line x1="11" y1="7" x2="23" y2="7" strokeWidth="2.2" />
        <circle cx="17" cy="4" r="1.3" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  // water: boat hull + waves
  return (
    <svg viewBox="0 0 40 30" className={className} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13 14V9h10v5" />
      <path d="M6 14h28l-3 7H9l-3-7z" fill="currentColor" opacity="0.18" />
      <path d="M3 24c3-2 6 2 9 0s6 2 9 0 6 2 9 0 5 1 7 0" />
    </svg>
  );
};

// Minimalist listener silhouette for the Loyalty crowd pictograph waffle.
export const CrowdPersonGlyph: React.FC<{ color: string; title: string }> = ({ color, title }) => (
  <svg viewBox="0 0 14 18" className="h-auto w-full" style={{ color }} aria-hidden="true">
    <title>{title}</title>
    <circle cx="7" cy="4.2" r="2.7" fill="currentColor" />
    <path d="M2.2 16.5c0-3.3 2.1-5.6 4.8-5.6s4.8 2.3 4.8 5.6H2.2z" fill="currentColor" />
  </svg>
);

export type WeatherKind = 'rain' | 'hot' | 'cold';

export const WeatherPictograph: React.FC<{ kind: WeatherKind; size?: number }> = ({ kind, size = 22 }) => {
  if (kind === 'rain') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 14.5A6.5 6.5 0 1 1 15.5 8h1.5a4 4 0 0 1 2 7.5" fill="currentColor" fillOpacity="0.14" />
        <path d="M8 18v3M12 17v3M16 18v3" />
      </svg>
    );
  }
  if (kind === 'hot') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4.5" fill="currentColor" fillOpacity="0.2" />
        <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M12 2v20M2 12h20M5 5l14 14M19 5L5 19" />
      <circle cx="12" cy="12" r="2.5" fill="currentColor" />
    </svg>
  );
};

export const WeatherUnitGlyph: React.FC<{ kind: WeatherKind }> = ({ kind }) => {
  if (kind === 'rain') {
    return (
      <svg width="11" height="13" viewBox="0 0 12 15" fill="currentColor" aria-hidden="true">
        <path d="M6 1C6 1 1.5 6.5 1.5 9.8a4.5 4.5 0 0 0 9 0C10.5 6.5 6 1 6 1z" />
      </svg>
    );
  }
  if (kind === 'hot') {
    return (
      <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <circle cx="8" cy="8" r="3.6" />
        <path
          d="M8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.5 1.5M11.5 11.5L13 13M13 3l-1.5 1.5M4.5 11.5L3 13"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
      <path d="M8 2v12M2 8h12M4 4l8 8M12 4l-8 8" />
    </svg>
  );
};

// Bespoke vector emblems for Show Habits (earned personal badges).
export const HabitEmblem: React.FC<{ id: HabitBadgeId; className?: string }> = ({ id, className = 'h-5 w-5' }) => {
  const paths: Record<HabitBadgeId, React.ReactNode> = {
    weeknight: (
      <>
        <path d="M18 14.5A6.5 6.5 0 0 1 9.5 6a6.5 6.5 0 1 0 8.5 8.5z" fill="currentColor" fillOpacity="0.2" />
        <path d="M15 4l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" fill="currentColor" stroke="none" />
      </>
    ),
    marathon: <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" fill="currentColor" fillOpacity="0.22" />,
    back_to_back: (
      <>
        <rect x="3" y="6" width="9" height="12" rx="1" fill="currentColor" fillOpacity="0.16" />
        <rect x="12" y="6" width="9" height="12" rx="1" fill="currentColor" fillOpacity="0.3" />
        <path d="M12 9v6" strokeDasharray="2 2" />
      </>
    ),
    b2b: (
      <>
        <circle cx="8" cy="12" r="4.5" fill="currentColor" fillOpacity="0.18" />
        <circle cx="16" cy="12" r="4.5" fill="currentColor" fillOpacity="0.18" />
        <path d="M10.5 9.5l3 5M13.5 9.5l-3 5" />
      </>
    ),
    tour_multi_stop: (
      <>
        <circle cx="5" cy="17" r="2.2" fill="currentColor" />
        <circle cx="12" cy="7" r="2.2" fill="currentColor" />
        <circle cx="19" cy="14" r="2.2" fill="currentColor" />
        <path d="M6.5 15.2L10.6 8.8M13.7 8.6L17.4 12.4" strokeDasharray="2 2" />
      </>
    ),
    reunion: (
      <>
        <path d="M4 12a8 8 0 0 1 13.7-5.6L20 4v5h-5l2-2A6 6 0 0 0 6 12" />
        <path d="M20 12a8 8 0 0 1-13.7 5.6L4 20v-5h5l-2 2A6 6 0 0 0 18 12" />
      </>
    ),
    special_set: <path d="M12 2.5l2.6 6.2 6.7.6-5.1 4.4 1.6 6.6L12 16.8l-5.8 3.5 1.6-6.6-5.1-4.4 6.7-.6L12 2.5z" fill="currentColor" fillOpacity="0.22" />,
    residency: (
      <>
        <path d="M4 11l8-6 8 6v9H4v-9z" fill="currentColor" fillOpacity="0.18" />
        <circle cx="12" cy="14" r="2.2" fill="currentColor" stroke="none" />
      </>
    ),
    sunrise: (
      <>
        <path d="M3 17h18" />
        <path d="M7 17a5 5 0 0 1 10 0" fill="currentColor" fillOpacity="0.25" />
        <path d="M12 5v4M5.6 10.6l2.2 2.2M18.4 10.6l-2.2 2.2" />
      </>
    ),
  };

  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[id]}
    </svg>
  );
};
