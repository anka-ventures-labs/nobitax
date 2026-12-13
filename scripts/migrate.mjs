import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsDir = path.resolve(__dirname, "../database/migrations");

// Stable 64-bit advisory lock key dedicated to Nobitax schema migrations.
const MIGRATION_ADVISORY_LOCK_KEY = "7020261213001";

export function computeMigrationSha256(sql) {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

/**
 * Ensure `schema_migrations` exists and smoothly upgrade legacy tables that used
 * `filename` instead of `version` or lacked `sha256`, atomically inside a transaction.
 */
export async function ensureAndUpgradeMigrationTable(client, logger = console) {
  await client.query("BEGIN");
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        sha256 TEXT NOT NULL DEFAULT '',
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const colsRes = await client.query(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'schema_migrations'
    `);
    const cols = new Set(colsRes.rows.map((r) => String(r.column_name)));

    if (cols.has("filename") && !cols.has("version")) {
      await client.query(
        "ALTER TABLE schema_migrations RENAME COLUMN filename TO version",
      );
      cols.delete("filename");
      cols.add("version");
      logger.log("UPGRADED schema_migrations: renamed legacy column filename -> version.");
    } else if (cols.has("filename") && cols.has("version")) {
      await client.query(
        "UPDATE schema_migrations SET version = filename WHERE version IS NULL AND filename IS NOT NULL",
      );
      await client.query(
        "ALTER TABLE schema_migrations DROP COLUMN filename",
      );
      logger.log("UPGRADED schema_migrations: consolidated legacy filename column into version.");
    }

    if (!cols.has("sha256")) {
      await client.query(`
        ALTER TABLE schema_migrations
        ADD COLUMN IF NOT EXISTS sha256 TEXT NOT NULL DEFAULT ''
      `);
      logger.log("UPGRADED schema_migrations: added sha256 column.");
    }

    if (!cols.has("applied_at")) {
      await client.query(`
        ALTER TABLE schema_migrations
        ADD COLUMN IF NOT EXISTS applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      `);
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function runMigrations({
  databaseUrl = process.env.DATABASE_URL,
  dir = migrationsDir,
  logger = console,
  client: injectedClient,
} = {}) {
  if (!injectedClient && !databaseUrl) {
    throw new Error("DATABASE_URL is required to run migrations.");
  }

  const ownsClient = !injectedClient;
  const client = injectedClient ?? new Client({ connectionString: databaseUrl });
  if (ownsClient) {
    await client.connect();
  }

  let lockAcquired = false;
  try {
    await client.query("SELECT pg_advisory_lock($1::bigint)", [
      MIGRATION_ADVISORY_LOCK_KEY,
    ]);
    lockAcquired = true;

    await ensureAndUpgradeMigrationTable(client, logger);

    const appliedRes = await client.query(
      "SELECT version, sha256 FROM schema_migrations ORDER BY version ASC",
    );
    const applied = new Map(
      appliedRes.rows.map((r) => [String(r.version), String(r.sha256 ?? "").trim()]),
    );

    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    let newlyApplied = 0;
    let skipped = 0;
    let backfilled = 0;

    for (const file of files) {
      const sql = readFileSync(path.join(dir, file), "utf8");
      const checksum = computeMigrationSha256(sql);

      if (applied.has(file)) {
        const recorded = applied.get(file);
        if (recorded && recorded !== checksum) {
          throw new Error(
            `Migration checksum mismatch for ${file}: recorded=${recorded}, current=${checksum}`,
          );
        }
        if (!recorded) {
          await client.query("BEGIN");
          try {
            await client.query(
              "UPDATE schema_migrations SET sha256 = $2 WHERE version = $1 AND (sha256 IS NULL OR sha256 = '')",
              [file, checksum],
            );
            await client.query("COMMIT");
            backfilled += 1;
            logger.log(`BACKFILLED sha256 (legacy): ${file} (${checksum.slice(0, 12)})`);
          } catch (error) {
            await client.query("ROLLBACK");
            throw error;
          }
        } else {
          logger.log(`SKIP (verified): ${file}`);
        }
        skipped += 1;
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (version, sha256) VALUES ($1, $2)",
          [file, checksum],
        );
        await client.query("COMMIT");
        newlyApplied += 1;
        logger.log(`APPLIED: ${file} (sha256=${checksum.slice(0, 12)})`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }

    logger.log(
      `Migrations complete: ${newlyApplied} applied, ${skipped} verified/skipped (${backfilled} legacy checksums backfilled).`,
    );
    return { newlyApplied, skipped, backfilled };
  } finally {
    if (lockAcquired) {
      await client
        .query("SELECT pg_advisory_unlock($1::bigint)", [
          MIGRATION_ADVISORY_LOCK_KEY,
        ])
        .catch(() => undefined);
    }
    if (ownsClient) {
      await client.end();
    }
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMain) {
  runMigrations().catch((err) => {
    console.error("Migration failed:", err);
    process.exit(1);
  });
}
