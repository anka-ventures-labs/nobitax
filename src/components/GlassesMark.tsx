/**
 * Nobitax brand mark — Option 02 "Sun-Halo Silhouette" (`docs/design/logo-options-v2/option-2-sun-halo.svg`):
 * Nobi's side-part hair, round glasses and calm smile set inside a sunflower disc.
 *
 * Full-colour and self-contained (it no longer inherits `currentColor`), so it reads the same on
 * ivory paper, white cards and the dark-navy chat surface. The exported name stays `GlassesMark`
 * so existing callers keep working; pass `size` (preferred) or the legacy `width`/`height`.
 */
const SUN = "#f6c445";
const INK = "#1b2952";

export function GlassesMark({
  size,
  width,
  height,
  className,
  title,
}: {
  size?: number;
  width?: number;
  height?: number;
  className?: string;
  title?: string;
}) {
  // The mark is square: one explicit dimension sizes both sides.
  const w = size ?? width ?? height ?? 40;
  const h = size ?? height ?? width ?? 40;
  return (
    <svg
      width={w}
      height={h}
      viewBox="0 0 64 64"
      className={className}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <circle cx="32" cy="32" r="30" fill={SUN} />
      <g transform="translate(32 33.4) scale(0.86) translate(-32 -34)">
        <path
          d="M11.7 37C10.6 22.5 18.6 11.6 30.6 10.6C39.4 9.9 47.4 12.4 51.2 18.6C53.7 22.6 53.9 29.6 52.5 35.6C50.9 31 48 28.2 43.8 27.4C38.2 26.4 31.4 26 26.6 22.4C25 21.2 23.9 20 23.2 18.4C21.4 24.6 17 30.2 11.7 37Z"
          fill={INK}
        />
        <g fill="none" stroke={INK} strokeWidth="3.8" strokeLinecap="round">
          <circle cx="24" cy="39.4" r="6.5" />
          <circle cx="40" cy="39.4" r="6.5" />
          <path d="M30.5 38.8Q32 36.2 33.5 38.8" />
        </g>
        <path d="M28 49.8Q32 52.8 36 49.8" fill="none" stroke={INK} strokeWidth="3.2" strokeLinecap="round" />
      </g>
    </svg>
  );
}

/** Large centred brand emblem (sign-in, Atum link): the Sun-Halo mark on a soft halo ring. */
export function BrandTile({ size = 76 }: { size?: number }) {
  return (
    <div className="nx-brandtile mx-auto" style={{ width: size, height: size }}>
      <GlassesMark size={size} />
    </div>
  );
}
