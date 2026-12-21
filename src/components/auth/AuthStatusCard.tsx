import type { ReactNode } from "react";
import { BrandTile } from "../GlassesMark";
import { Icon } from "../Icon";

export type AuthStatusTone = "ok" | "warn" | "risk" | "busy" | "brand";

const TONE: Record<Exclude<AuthStatusTone, "busy" | "brand">, { bg: string; fg: string }> = {
  ok: { bg: "var(--okB)", fg: "var(--okT)" },
  warn: { bg: "var(--wB)", fg: "var(--wI)" },
  risk: { bg: "var(--rB)", fg: "var(--rT)" },
};

/** Centered single-purpose auth card (reset password / verify email) on the same 440px column. */
export function AuthStatusCard({
  tone,
  icon,
  title,
  body,
  children,
}: {
  tone: AuthStatusTone;
  icon?: string;
  title: string;
  body?: string;
  children?: ReactNode;
}) {
  return (
    <div className="mx-auto w-full pb-6 pt-6" style={{ maxWidth: 440 }}>
      <BrandTile size={68} />
      <div className="nx-card lift mt-5" style={{ padding: "22px 20px" }} aria-live="polite">
        <div className="text-center">
          {tone === "busy" ? (
            <div className="mx-auto grid place-items-center" style={{ width: 56, height: 56 }}>
              <span className="nx-spin" aria-hidden style={{ width: 28, height: 28 }} />
            </div>
          ) : tone !== "brand" && icon ? (
            <div
              className="mx-auto grid place-items-center"
              style={{ width: 56, height: 56, borderRadius: "50%", background: TONE[tone].bg, color: TONE[tone].fg }}
            >
              <Icon name={icon} size="lg" />
            </div>
          ) : null}
          <h1 className={`nx-h2 ${tone === "brand" ? "" : "mt-3"}`} style={{ fontSize: 22, lineHeight: "30px" }}>
            {title}
          </h1>
          {body ? (
            <p className="nx-sub mt-1.5" style={{ fontSize: 14.5, lineHeight: "22px" }}>
              {body}
            </p>
          ) : null}
        </div>
        {children ? <div className="mt-4 grid gap-3">{children}</div> : null}
      </div>
    </div>
  );
}
