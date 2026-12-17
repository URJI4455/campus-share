import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/e2e",
  use: {
    baseURL: "http://127.0.0.1:5173",
    headless: true,
    serviceWorkers: "block",
    channel: process.env.PLAYWRIGHT_CHANNEL as "msedge" | undefined,
  },
  webServer: {
    command:
      "node node_modules/vite/bin/vite.js --host 127.0.0.1 --configLoader runner",
    cwd: "apps/web",
    port: 5173,
    reuseExistingServer: !process.env.CI,
  },
});
