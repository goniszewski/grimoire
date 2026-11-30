import { defineConfig, devices } from "@playwright/test";

// The mocked suites need the Vite dev server; the real-daemon project spawns
// its own daemon (which serves the built frontend), so the dev server can be
// skipped with GRIMOIRE_E2E_SKIP_DEV_SERVER=1 (used by test:e2e:real).
const webServer =
  process.env.GRIMOIRE_E2E_SKIP_DEV_SERVER === "1"
    ? []
    : [
        {
          command: "npm run dev",
          url: "http://localhost:8080",
          reuseExistingServer: true,
          timeout: 30_000,
        },
      ];

export default defineConfig({
  testDir: "./e2e",
  testIgnore: "**/demo.spec.ts",
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://localhost:8080",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      testIgnore: ["**/demo.spec.ts", "**/real-daemon/**"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      // TASK-140: real isolated daemon + built frontend, no request mocking.
      name: "chromium-real-daemon",
      testMatch: "**/real-daemon/**/*.spec.ts",
      timeout: 120_000,
      use: { ...devices["Desktop Chrome"], screenshot: "only-on-failure" },
    },
  ],
  webServer,
});
