import type { Config } from "drizzle-kit";

// Only used by `bun run db:generate`, which needs no database; the migrator at
// boot (src/lib/migrate.ts) reads the generated folder directly.
export default {
  schema: "./src/schema.ts",
  out: "./drizzle/migrations",
  dialect: "postgresql",
  strict: true,
} satisfies Config;
