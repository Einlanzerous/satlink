import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

// Dev only: forward /api to the server and add the bearer token here, in the dev server
// process. The variable has no VITE_ prefix, so it is never exposed to client code or bundled.
const target = process.env.SATLINK_API_URL ?? "http://localhost:4015";
const token = process.env.SATLINK_DEV_API_TOKEN;

export default defineConfig({
  plugins: [vue()],
  server: {
    proxy: {
      "/api": {
        target,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      },
    },
  },
  // tokens.css is read as text by the contrast test, so vitest must not blank it.
  test: {
    environment: "happy-dom",
    include: ["test/**/*.test.ts"],
    css: { include: [/tokens\.css/] },
  },
});
