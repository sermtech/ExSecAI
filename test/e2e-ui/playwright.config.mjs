/**
 * Playwright Test config for the UI end-to-end suite.
 *
 * The dashboard is booted by the runner itself against a THROWAWAY data root --
 * never `D:\ExSecAI-Data`, per the 2026-07-27 data-loss record, since these
 * tests create workspaces and spawn real PTYs. It also never reuses a running
 * server: the owner's dashboard on 3001/3002 is left alone.
 *
 * Prereq: the client must be built (`npx vite build` in scripts/dashboard/client)
 * -- the server serves client/dist, so an unbuilt tree tests the previous bundle.
 *
 * Usage:  npx playwright test --config test/e2e-ui/playwright.config.mjs
 */
import { defineConfig } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.E2E_PORT || 3982);
const ORIGIN = `http://127.0.0.1:${PORT}`;

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
  throw new Error('client/dist is missing - run `npx vite build` in scripts/dashboard/client first');
}

// One root per run. Workers re-import this file, so the directory name differs
// per worker -- harmless, because only the main process starts the webServer and
// the specs address it over HTTP.
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-e2e-data-'));

export default defineConfig({
  testDir: path.dirname(fileURLToPath(import.meta.url)),
  timeout: 180_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: ORIGIN,
    // Bundled chromium is firewall-blocked on this box (every goto returns
    // ERR_NETWORK_ACCESS_DENIED); the installed Chrome is allowed.
    channel: 'chrome',
    viewport: { width: 1440, height: 900 },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `node ${JSON.stringify(path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js'))}`,
    cwd: CODE_ROOT,
    env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
    url: `${ORIGIN}/api/status`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
