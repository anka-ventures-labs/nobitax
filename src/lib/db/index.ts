import { MemoryNobitaxRepository } from "./memory-repo";
import {
  getActivePgTxClient,
  PgNobitaxRepository,
  type PgQueryExecutor,
} from "./pg-repo";
import type { NobitaxRepository } from "./types";

declare global {
  var __nobitaxRepository: NobitaxRepository | undefined;
}

export function getRepository(): NobitaxRepository {
  if (globalThis.__nobitaxRepository) {
    return globalThis.__nobitaxRepository;
  }
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const usePostgres =
    Boolean(databaseUrl) &&
    databaseUrl !== "memory" &&
    process.env.NOBITAX_DB_DRIVER !== "memory";

  const repo: NobitaxRepository = usePostgres
    ? new PgNobitaxRepository(databaseUrl!)
    : new MemoryNobitaxRepository();

  globalThis.__nobitaxRepository = repo;
  return repo;
}

export function resolvePgExecutor(
  repo?: NobitaxRepository,
): PgQueryExecutor | null {
  if (repo) {
    if (repo instanceof PgNobitaxRepository) {
      return repo;
    }
    return null;
  }
  const txClient = getActivePgTxClient();
  if (txClient) {
    return txClient;
  }
  const activeRepo = getRepository();
  if (activeRepo instanceof PgNobitaxRepository) {
    return activeRepo;
  }
  return null;
}

export function setRepository(repo: NobitaxRepository): void {
  globalThis.__nobitaxRepository = repo;
}

export function resetRepository(): MemoryNobitaxRepository {
  const repo = new MemoryNobitaxRepository();
  globalThis.__nobitaxRepository = repo;
  return repo;
}

export * from "./types";
export type { PendingActionRepository } from "./pending-actions";
export {
  CheckConstraintError,
  ConsentFenceError,
  MemoryNobitaxRepository,
  UniqueConstraintError,
} from "./memory-repo";
export {
  getActivePgTxClient,
  PgNobitaxRepository,
  toIso,
  toNullableIso,
  type PgQueryExecutor,
} from "./pg-repo";
