import { randomUUID } from "node:crypto";
import {
  getRepository,
  type AccountRecord,
  type NobitaxRepository,
} from "@/lib/db";

export interface BetterAuthAccountBridgeInput {
  authUserId: string;
  email: string;
  displayName?: string | null;
  emailVerified: boolean;
  providers: readonly string[];
}

function normalizeProviders(providers: readonly string[]): string[] {
  return [...new Set(providers.map((p) => p.trim()).filter(Boolean))].sort();
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "23505";
}

/**
 * Bridge a Better Auth user to Nobitax's domain `accounts` table.
 *
 * Rules:
 * 1. Look up by `authUserId` first. Refuse access (`null`) if status === "erased".
 * 2. Otherwise look up by normalized `email`:
 *    - If status === "erased", refuse access (`null`).
 *    - If already bound to a different `authUserId`, fail closed (`null`).
 *    - If verified, active and unlinked (`auth_user_id IS NULL`), bind `authUserId` atomically.
 * 3. Otherwise create a new Nobitax `accounts` row (`acc_<uuid>`) linked to `authUserId`.
 * 4. Keep `emailVerifiedAt` and `authProviders` metadata synced.
 */
export async function ensureNobitaxAccountForAuthUser(
  input: BetterAuthAccountBridgeInput,
  repo: NobitaxRepository = getRepository(),
): Promise<AccountRecord | null> {
  const authUserId = input.authUserId.trim();
  const email = input.email.trim().toLowerCase();
  if (!authUserId || !email) {
    return null;
  }

  const displayName =
    input.displayName?.trim() || email.split("@")[0] || "Người dùng";
  const providers = normalizeProviders(input.providers);
  const verifiedTimestamp = input.emailVerified ? new Date().toISOString() : null;

  // 1. Direct lookup by auth_user_id
  const byAuthId = await repo.findAccountByAuthUserId(authUserId);
  if (byAuthId) {
    if (byAuthId.status === "erased") {
      return null;
    }
    const existingProviders = normalizeProviders(byAuthId.authProviders ?? []);
    const mergedProviders = normalizeProviders([
      ...existingProviders,
      ...providers,
    ]);
    const needsVerifiedSync = Boolean(verifiedTimestamp && !byAuthId.emailVerifiedAt);
    const needsProvidersSync = !sameStringArray(existingProviders, mergedProviders);

    if (needsVerifiedSync || needsProvidersSync) {
      const updated = await repo.updateAccountAuthMetadata({
        accountId: byAuthId.id,
        emailVerifiedAt: needsVerifiedSync ? verifiedTimestamp : undefined,
        authProviders: needsProvidersSync ? mergedProviders : undefined,
      });
      return updated && updated.status === "active" ? updated : null;
    }
    return byAuthId;
  }

  // 2. Lookup by normalized email (link existing unlinked Nobitax account atomically)
  const byEmail = await repo.findAccountByEmail(email);
  if (byEmail) {
    if (byEmail.status === "erased") {
      return null;
    }
    if (byEmail.authUserId && byEmail.authUserId !== authUserId) {
      return null;
    }
    // Only proof of mailbox ownership can authorize a first binding.
    if (!byEmail.authUserId && !input.emailVerified) return null;
    const bound = await repo.bindAuthUserToAccount({
      accountId: byEmail.id,
      authUserId,
      displayName,
      emailVerifiedAt: verifiedTimestamp,
      authProviders: providers,
    });
    return bound && bound.status === "active" ? bound : null;
  }

  // 3. Create new linked Nobitax account (race-safe on unique constraint)
  try {
    return await repo.createAccount({
      id: `acc_${randomUUID()}`,
      email,
      displayName,
      authUserId,
      emailVerifiedAt: verifiedTimestamp,
      authProviders: providers,
    });
  } catch (error) {
    if (!isUniqueViolation(error)) {
      throw error;
    }
    const racedByAuth = await repo.findAccountByAuthUserId(authUserId);
    if (racedByAuth) {
      return racedByAuth.status === "active" ? racedByAuth : null;
    }
    const racedByEmail = await repo.findAccountByEmail(email);
    if (input.emailVerified && racedByEmail && racedByEmail.status === "active" && !racedByEmail.authUserId) {
      return repo.bindAuthUserToAccount({
        accountId: racedByEmail.id,
        authUserId,
        displayName,
        emailVerifiedAt: verifiedTimestamp,
        authProviders: providers,
      });
    }
    return null;
  }
}
