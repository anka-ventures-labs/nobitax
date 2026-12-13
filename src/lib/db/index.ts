import { MemoryNobitaxRepository } from "./memory-repo";
import { PgNobitaxRepository } from "./pg-repo";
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

export function setRepository(repo: NobitaxRepository): void {
  globalThis.__nobitaxRepository = repo;
}

export function resetRepository(): MemoryNobitaxRepository {
  const repo = new MemoryNobitaxRepository();
  globalThis.__nobitaxRepository = repo;
  return repo;
}

export * from "./types";
export {
  CheckConstraintError,
  ConsentFenceError,
  MemoryNobitaxRepository,
  UniqueConstraintError,
} from "./memory-repo";
export { PgNobitaxRepository } from "./pg-repo";
