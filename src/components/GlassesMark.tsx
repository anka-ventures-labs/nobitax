/** Nobi's round-glasses emblem (mockup `#emb` symbol). Inherits `currentColor`. */
export function GlassesMark({
  width = 40,
  className,
  title,
}: {
  width?: number;
  className?: string;
  title?: string;
}) {
  return (
    <svg
      width={width}
      height={width / 2}
      viewBox="0 0 64 32"
      className={className}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <g fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round">
        <circle cx="18" cy="17" r="10.5" />
        <circle cx="46" cy="17" r="10.5" />
        <path d="M28.6 15.2q3.4-3.6 6.8 0" />
        <path d="M7.6 14.6L2.8 10.6M56.4 14.6l4.8-4" />
      </g>
    </svg>
  );
}

/** Navy rounded tile carrying the emblem — used for brand marks and the Nobi avatar. */
export function BrandTile({ size = 76 }: { size?: number }) {
  return (
    <div
      className="mx-auto grid place-items-center"
      style={{
        width: size,
        height: size,
        borderRadius: size * 0.26,
        background: "var(--nobitax-navy)",
        color: "var(--nobitax-cream)",
      }}
    >
      <GlassesMark width={size * 0.68} />
    </div>
  );
}
