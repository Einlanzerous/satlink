import { defineConfig, devices } from "@playwright/test";

// Firefox is the primary browser (CLAUDE.md, "Browser target"), so it is the only project.
// The app is the production build served by `vite preview`, with /api proxied to the
// synthetic mock: no real estate is ever read.
const MOCK_PORT = 4591;
const APP_PORT = 4592;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  use: { baseURL: `http://127.0.0.1:${APP_PORT}` },
  projects: [{ name: "firefox", use: { ...devices["Desktop Firefox"] } }],
  webServer: [
    {
      command: "bun dev/mock-api.ts",
      env: { MOCK_PORT: String(MOCK_PORT) },
      url: `http://127.0.0.1:${MOCK_PORT}/api/overview`,
      reuseExistingServer: false,
    },
    {
      command: `bunx vite preview --host 127.0.0.1 --port ${APP_PORT} --strictPort`,
      env: { SATLINK_API_URL: `http://127.0.0.1:${MOCK_PORT}` },
      url: `http://127.0.0.1:${APP_PORT}`,
      reuseExistingServer: false,
    },
  ],
});
