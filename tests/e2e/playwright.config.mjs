// Playwright config for the browser e2e / visual suite. Run from the repo root:
//   npm run test:e2e            (builds the apps into node_modules/.cache/lb-e2e, serves fixtures, runs the specs)
//   npm run test:visual:update  (rewrites tests/e2e/baselines/*.png)
// Software WebGL (SwiftShader) so it runs the same on a laptop and on a GPU-less CI runner. One browser at a time.
import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT || 4180);
const GL_ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'];

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  outputDir: process.env.E2E_OUT || 'test-results',
  // per test; E2E_TIMEOUT raises it on a crowded machine (software GL shares the CPU with everything else)
  timeout: Number(process.env.E2E_TIMEOUT || 300_000),
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]] : [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    browserName: 'chromium',
    viewport: { width: 960, height: 600 },
    launchOptions: { args: GL_ARGS },
    // fixed locale/zone: the app formats Berlin times, and the day/night light follows the (frozen) clock
    locale: 'en-GB',
    timezoneId: 'Europe/Berlin',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'dpr1', use: { deviceScaleFactor: 1 } },
    { name: 'dpr2', use: { deviceScaleFactor: 2 } },
  ],
  webServer: {
    command: `node server.mjs --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/healthz`,
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
    stdout: 'pipe',
    env: { ...process.env },
  },
});
