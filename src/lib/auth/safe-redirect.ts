/**
 * Safe post-auth redirect path sanitization (Andy parity).
 *
 * Ensures `next` / `callbackURL` stays strictly inside Nobitax's own origin:
 * rejects protocol-relative URLs (`//evil.com`), backslashes (`/\evil.com`),
 * encoded slash smuggling (`/%2f/evil.com`), full external URLs, and control chars.
 */

export const DEFAULT_AUTH_REDIRECT = "/chat";

export function sanitizeNextPath(
  raw: string | null | undefined,
  fallback: string = DEFAULT_AUTH_REDIRECT,
): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return fallback;
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return fallback;
  if (trimmed.includes("\\") || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return fallback;
  }

  try {
    const decoded = decodeURIComponent(trimmed);
    if (decoded.startsWith("//") || decoded.includes("\\")) {
      return fallback;
    }
  } catch {
    return fallback;
  }

  if (!/^\/[A-Za-z0-9_\-/?=&.%#]*$/.test(trimmed)) {
    return fallback;
  }

  try {
    const parsed = new URL(trimmed, "https://nobitax.local");
    // Dot-segment normalization can expose a new leading double slash.
    if (parsed.origin !== "https://nobitax.local" ||
        decodeURIComponent(parsed.pathname).startsWith("//")) {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
