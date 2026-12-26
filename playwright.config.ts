import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests run against the production build, at phone size first, and
 * under a sub-path like the one GitHub Pages uses.
 */
export default defineConfig({
  testDir: 'tests/e2e',
  forbidOnly: Boolean(process.env.CI),
  // The retry records a trace. A test that needs one still fails the run.
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: Boolean(process.env.CI),
  use: {
    baseURL: process.env.E2E_URL ?? 'http://localhost:4173/circuitforge/',
    trace: 'retain-on-failure',
    launchOptions: { executablePath: process.env.E2E_CHROME },
  },
  projects: [
    { name: 'phone', use: { viewport: { width: 384, height: 824 }, isMobile: true, hasTouch: true } },
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } }, grep: /@layout/ },
  ],
  webServer: process.env.E2E_URL
    ? undefined
    : { command: 'npm run preview', url: 'http://localhost:4173/circuitforge/', reuseExistingServer: !process.env.CI },
});
