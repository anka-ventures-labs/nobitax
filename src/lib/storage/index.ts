import path from "node:path";
import type { VaultStorageAdapter } from "./adapter";
import { LocalFsStorageAdapter } from "./local-fs";

declare global {
  var __nobitaxStorage: VaultStorageAdapter | undefined;
}

export function getStorageAdapter(): VaultStorageAdapter {
  if (globalThis.__nobitaxStorage) {
    return globalThis.__nobitaxStorage;
  }
  const rootDir =
    process.env.NOBITAX_VAULT_DIR ||
    path.resolve(process.cwd(), ".nobitax-vault");
  const hmacSecret =
    process.env.NOBITAX_STORAGE_HMAC_SECRET || "dev-storage-hmac-secret";
  const adapter = new LocalFsStorageAdapter({ rootDir, hmacSecret });
  globalThis.__nobitaxStorage = adapter;
  return adapter;
}

export function setStorageAdapter(adapter: VaultStorageAdapter): void {
  globalThis.__nobitaxStorage = adapter;
}

export * from "./adapter";
export { LocalFsStorageAdapter } from "./local-fs";
