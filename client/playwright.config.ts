import { createServer } from "node:net";
import { defineConfig, devices } from "@playwright/test";

// Firefox is the primary browser (CLAUDE.md, "Browser target"), so it is the only project.
// The app is the production build served by `vite preview`, with /api proxied to the
// synthetic mock: no real estate is ever read.

// Ask the OS for a free port so concurrent runs on one box never collide.
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

// Playwright evaluates this file in the runner and again in every worker. The runner
// picks the ports and exports them; workers inherit the environment and reuse them, so
// `use.baseURL` and the web servers always agree.
const MOCK_PORT = Number(process.env.SATLINK_E2E_MOCK_PORT) || (await freePort());
const APP_PORT = Number(process.env.SATLINK_E2E_APP_PORT) || (await freePort());
process.env.SATLINK_E2E_MOCK_PORT = String(MOCK_PORT);
process.env.SATLINK_E2E_APP_PORT = String(APP_PORT);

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
