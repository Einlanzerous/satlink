import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

// Dev only: forward /api to the mock (`bun run mock`, port 4015). A real server refuses a request
// with no Cloudflare Access assertion, which only the edge can mint (SATL-16).
const target = process.env.SATLINK_API_URL ?? "http://localhost:4015";

export default defineConfig({
  plugins: [vue()],
  // Firefox is the primary browser; 160 is the floor (CLAUDE.md, "Browser target").
  build: { target: ["es2022", "firefox160", "chrome120", "safari17"] },
  server: {
    proxy: {
      "/api": { target },
    },
  },
  // tokens.css is read as text by the contrast test, so vitest must not blank it.
  test: {
    environment: "happy-dom",
    include: ["test/**/*.test.ts"],
    css: { include: [/tokens\.css/] },
  },
});
