import { readdir } from "node:fs/promises";
import { createDatabase, type Database } from "./database";

interface Migration {
  filename: string;
  source: string;
  checksum: string;
}

interface AppliedMigration {
  filename: string;
  checksum: string;
}

const migrationDirectory = new URL("../migrations/", import.meta.url);

async function readMigrations(directory: URL): Promise<Migration[]> {
  const filenames = (await readdir(directory)).filter((filename) => filename.endsWith(".sql")).sort();

  const numbers = new Set<string>();
  return Promise.all(filenames.map(async (filename) => {
    if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(filename)) {
      throw new Error(`Invalid migration filename: ${filename}`);
    }
    const number = filename.slice(0, 4);
    if (numbers.has(number)) {
      throw new Error(`Duplicate migration number: ${number}`);
    }
    numbers.add(number);

    const bytes = await Bun.file(new URL(filename, directory)).bytes();
    return {
      filename,
      source: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      checksum: Bun.SHA256.hash(bytes, "hex"),
    };
  }));
}

/** Keep the ledger and all pending DDL atomic under a transaction-scoped migration lock. */
export async function migrate(database: Database, directory = migrationDirectory): Promise<string[]> {
  const migrations = await readMigrations(directory);

  return database.begin(async (tx) => {
    // Two fixed integers reserve an advisory lock for this migration stream in the current database.
    await tx`SELECT pg_advisory_xact_lock(1129074490, 1)`;
    await tx`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename text COLLATE "C" PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `;

    const applied = await tx<AppliedMigration[]>`SELECT filename, checksum FROM schema_migrations ORDER BY filename`;
    for (const [index, row] of applied.entries()) {
      const migration = migrations[index];
      if (migration?.filename !== row.filename || migration.checksum !== row.checksum) {
        throw new Error(`Applied migration history does not match source at ${row.filename}.`);
      }
    }

    const pending = migrations.slice(applied.length);
    for (const migration of pending) {
      // Only repository-owned SQL files enter this path. Application data uses tagged SQL parameters.
      await tx.unsafe(migration.source).simple();
      await tx`
        INSERT INTO schema_migrations (filename, checksum)
        VALUES (${migration.filename}, ${migration.checksum})
      `;
    }
    return pending.map(({ filename }) => filename);
  });
}

if (import.meta.main) {
  const database = createDatabase();
  try {
    const applied = await migrate(database);
    console.info(applied.length === 0 ? "Database is up to date." : `Applied ${applied.join(", ")}.`);
  } finally {
    await database.end();
  }
}
