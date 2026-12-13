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

export async function runMigrations({
  databaseUrl = process.env.DATABASE_URL,
  dir = migrationsDir,
  logger = console,
} = {}) {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to run migrations.");
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  let lockAcquired = false;
  try {
    await client.query("SELECT pg_advisory_lock($1::bigint)", [
      MIGRATION_ADVISORY_LOCK_KEY,
    ]);
    lockAcquired = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        sha256 TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Smoothly upgrade legacy ledger rows created before sha256 column existed.
    await client.query(`
      ALTER TABLE schema_migrations
      ADD COLUMN IF NOT EXISTS sha256 TEXT NOT NULL DEFAULT '';
    `);

    const appliedRes = await client.query(
      "SELECT version, sha256 FROM schema_migrations ORDER BY version ASC",
    );
    const applied = new Map(
      appliedRes.rows.map((r) => [String(r.version), String(r.sha256 ?? "")]),
    );

    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    let newlyApplied = 0;
    let skipped = 0;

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
          await client.query(
            "UPDATE schema_migrations SET sha256 = $2 WHERE version = $1",
            [file, checksum],
          );
        }
        logger.log(`SKIP (verified): ${file}`);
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
      `Migrations complete: ${newlyApplied} applied, ${skipped} verified/skipped.`,
    );
    return { newlyApplied, skipped };
  } finally {
    if (lockAcquired) {
      await client
        .query("SELECT pg_advisory_unlock($1::bigint)", [
          MIGRATION_ADVISORY_LOCK_KEY,
        ])
        .catch(() => undefined);
    }
    await client.end();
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
