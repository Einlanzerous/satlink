import { afterAll, expect, test } from "bun:test";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL_TEST!, { max: 1 });

afterAll(() => sql.end());

test("the integration tier is wired to a throwaway database", async () => {
  const [row] = await sql<{ name: string }[]>`select current_database() as name`;
  expect(row?.name.endsWith("_test")).toBe(true);
});
