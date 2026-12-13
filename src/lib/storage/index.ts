import path from "node:path";
import type { VaultStorageAdapter } from "./adapter";
import { LocalFsStorageAdapter } from "./local-fs";

declare global {
  var __nobitaxStorage: VaultStorageAdapter | undefined;
}

function isTestEnvironment(): boolean {
  return process.env.NODE_ENV === "test" || process.env.VITEST === "true";
}

export function resolveStorageSigningKey(): string {
  const configured =
    process.env.NOBITAX_STORAGE_SIGNING_KEY?.trim() ||
    process.env.NOBITAX_STORAGE_HMAC_SECRET?.trim();
  if (configured) {
    return configured;
  }
  if (isTestEnvironment()) {
    return "test-only-storage-signing-key";
  }
  throw new Error(
    "NOBITAX_STORAGE_SIGNING_KEY is required in non-test environments.",
  );
}

export function getStorageAdapter(): VaultStorageAdapter {
  if (globalThis.__nobitaxStorage) {
    return globalThis.__nobitaxStorage;
  }
  const rootDir =
    process.env.NOBITAX_VAULT_DIR ||
    path.resolve(process.cwd(), ".nobitax-vault");
  const hmacSecret = resolveStorageSigningKey();
  const adapter = new LocalFsStorageAdapter({ rootDir, hmacSecret });
  globalThis.__nobitaxStorage = adapter;
  return adapter;
}

export function setStorageAdapter(adapter: VaultStorageAdapter): void {
  globalThis.__nobitaxStorage = adapter;
}

export function resetStorageAdapter(): void {
  globalThis.__nobitaxStorage = undefined;
}

export * from "./adapter";
export { LocalFsStorageAdapter } from "./local-fs";
