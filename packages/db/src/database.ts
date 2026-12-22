import postgres from "postgres";

export function databaseUrl(value: string | undefined): URL {
  const url = URL.parse(value ?? "");
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || url.pathname.length < 2) {
    throw new Error("Set DATABASE_URL to a PostgreSQL URL with a hostname and database name.");
  }
  return url;
}

export function createDatabase(value: string | undefined = process.env.DATABASE_URL) {
  return postgres(databaseUrl(value).href, { types: { bigint: postgres.BigInt } });
}

export type Database = ReturnType<typeof createDatabase>;
