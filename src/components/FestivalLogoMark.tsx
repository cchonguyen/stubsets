import React from 'react';
import type { LogoTreatment } from '../server/lineup/types';
import { logoUrlsForKey } from '../services/logoUpload';

export interface FestivalLogoMarkProps {
  /** Either a stored R2 key (`logos/<hash>-512.webp`) or a preview `data:` URL. */
  logoKey?: string | null;
  previewDataUrl?: string | null;
  width?: number | null;
  height?: number | null;
  treatment?: LogoTreatment | null;
  variant?: '512' | '1024';
  alt: string;
  decorative?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Shared festival logo renderer used in both Manage preview swatches and ticket headers/stubs.
 * - `full_color`: renders untouched `<img>` (never CSS-inverted).
 * - `mono_dark` / `mono_light`: renders an invisible intrinsic-sizing `<img>` with a
 *   `position: absolute; inset: 0` CSS `mask-image` + `background-color: currentColor` overlay
 *   so monochrome marks never collapse to 0px and always tint to exact ticket ink.
 */
export const FestivalLogoMark: React.FC<FestivalLogoMarkProps> = ({
  logoKey,
  previewDataUrl,
  width,
  height,
  treatment = 'full_color',
  variant = '512',
  alt,
  decorative = false,
  className = '',
  style,
}) => {
  const urls = logoUrlsForKey(logoKey);
  const src = previewDataUrl || (urls ? (variant === '1024' ? urls.url1024 : urls.url512) : null);
  if (!src) return null;

  const mode: LogoTreatment = treatment ?? 'full_color';
  const hasDims = typeof width === 'number' && width > 0 && typeof height === 'number' && height > 0;
  const aspectRatio = hasDims ? `${width} / ${height}` : undefined;

  if (mode === 'mono_dark' || mode === 'mono_light') {
    const maskUrl = `url("${src.replace(/"/g, '\\"')}")`;
    return (
      <span
        className={`festival-logo-mark festival-logo-mark--mono ${className}`.trim()}
        style={{
          position: 'relative',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          ...(aspectRatio ? { aspectRatio } : {}),
          ...style,
        }}
        data-logo-treatment={mode}
        role={decorative ? undefined : 'img'}
        aria-label={decorative ? undefined : alt}
        aria-hidden={decorative ? true : undefined}
      >
        <img
          src={src}
          alt=""
          aria-hidden="true"
          width={hasDims ? width! : undefined}
          height={hasDims ? height! : undefined}
          loading="lazy"
          decoding="async"
          style={{
            display: 'block',
            opacity: 0,
            pointerEvents: 'none',
            maxWidth: '100%',
            maxHeight: '100%',
            width: 'auto',
            height: 'auto',
            objectFit: 'contain',
          }}
        />
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            backgroundColor: 'currentColor',
            maskImage: maskUrl,
            WebkitMaskImage: maskUrl,
            maskRepeat: 'no-repeat',
            WebkitMaskRepeat: 'no-repeat',
            maskPosition: 'center',
            WebkitMaskPosition: 'center',
            maskSize: 'contain',
            WebkitMaskSize: 'contain',
          }}
        />
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={decorative ? '' : alt}
      aria-hidden={decorative ? true : undefined}
      width={hasDims ? width! : undefined}
      height={hasDims ? height! : undefined}
      loading="lazy"
      decoding="async"
      data-logo-treatment="full_color"
      className={`festival-logo-mark festival-logo-mark--color ${className}`.trim()}
      style={{
        objectFit: 'contain',
        ...(aspectRatio ? { aspectRatio } : {}),
        ...style,
      }}
    />
  );
};
