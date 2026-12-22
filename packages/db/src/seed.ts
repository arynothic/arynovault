import { createDatabase, databaseUrl, type Database } from "./database";

const demo = {
  id: "4bac5cba-fe1b-4dd5-9eb4-676742dcb547",
  email: "demo@example.test",
  projects: "de24e0b2-c364-4611-b3de-3c48b9f4bc36",
  archive: "2bece717-3dec-498a-a8e4-71f4195fa469",
} as const;

export async function seedDemo(database: Database, password: string, quota: bigint): Promise<void> {
  if (password.length < 12) throw new Error("Set DEMO_PASSWORD to at least 12 characters.");
  const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });

  await database.begin(async (tx) => {
    await tx`
      INSERT INTO users (id, email, display_name, password_hash, quota_bytes)
      VALUES (${demo.id}, ${demo.email}, 'CloudVault Demo', ${passwordHash}, ${quota})
      ON CONFLICT (id) DO NOTHING
    `;

    const [user] = await tx<{ email: string }[]>`SELECT email FROM users WHERE id = ${demo.id}`;
    if (user?.email !== demo.email) {
      throw new Error("The demo user ID belongs to an existing account.");
    }

    await tx`
      INSERT INTO drive_items (id, owner_id, parent_id, kind, name) VALUES
        (${demo.projects}, ${demo.id}, NULL, 'folder', 'Projects'),
        (${demo.archive}, ${demo.id}, ${demo.projects}, 'folder', 'Archive')
      ON CONFLICT (id) DO NOTHING
    `;
  });
}

if (import.meta.main) {
  const localUrl = databaseUrl(process.env.DATABASE_URL);
  if (
    process.env.NODE_ENV === "production"
    || !["localhost", "127.0.0.1"].includes(localUrl.hostname)
  ) {
    throw new Error("Demo seeding requires a local database connection outside production.");
  }

  const quotaBytes = process.env.DEFAULT_STORAGE_QUOTA_BYTES ?? "1073741824";
  if (!/^[1-9]\d*$/.test(quotaBytes) || BigInt(quotaBytes) > 9223372036854775807n) {
    throw new Error("Set DEFAULT_STORAGE_QUOTA_BYTES to a positive PostgreSQL bigint.");
  }

  const database = createDatabase(localUrl.href);
  try {
    await seedDemo(database, process.env.DEMO_PASSWORD ?? "", BigInt(quotaBytes));
    console.info(`Demo data is available for ${demo.email}.`);
  } finally {
    await database.end();
  }
}
