/**
 * T19: Debugging Tools E2E tests
 * T21: Error Handling & Edge Cases E2E tests
 *
 * Both suites share a SINGLE session and fixture server (headless playwright-cli).
 *
 * Removed cases (agent-browser-only product features, no playwright-cli counterpart):
 *   T20.1 content boundaries wrap output -- agent-browser output-wrapping feature.
 *   T20.2 domain restriction is configurable -- agent-browser domain allowlist (the case asserted nothing).
 *   T20.3 output respects AGENT_BROWSER_MAX_OUTPUT -- agent-browser env-var output cap.
 *   T20.4 auth vault lifecycle -- agent-browser credential vault (auth vault save/list/delete).
 *   T20.5 auth vault login -- agent-browser credential vault login.
 *   T21.9 agent-browser is available as direct CLI -- tested the agent-browser binary itself (--version).
 * T19.2 `errors` becomes the console command: playwright-cli reports uncaught page errors there.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createFixtureServer,
  pwRun,
  pwEval,
  pwWorkDir,
  pwClose,
  uniqueSession,
} from './helpers/playwright-cli-harness.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Shared across all suites in this file
const SHARED_SESSION = uniqueSession('dse');
let sharedBaseUrl;
let sharedFixtureServer;
let readyPromise = null;

async function ensureReady() {
  if (!readyPromise) {
    readyPromise = (async () => {
      sharedFixtureServer = createFixtureServer();
      sharedBaseUrl = await sharedFixtureServer.start();
      await pwRun(['open', `${sharedBaseUrl}/basic.html`], { session: SHARED_SESSION });
    })();
  }
  await readyPromise;
}

/** A localhost port nothing listens on. */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

describe('T19: Debugging Tools', () => {
  before(async () => { await ensureReady(); });

  // T19.1: console
  it('T19.1 console shows page console.log messages', async () => {
    await pwRun(['goto', `${sharedBaseUrl}/interactive.html`], { session: SHARED_SESSION });
    const output = await pwRun(['console'], { session: SHARED_SESSION });
    assert.ok(output.includes('[LOG] test-console-message'), `console should list the page's console.log, got: ${output}`);
  });

  // T19.2: uncaught JavaScript errors
  it('T19.2 console shows uncaught JavaScript errors', async () => {
    await pwRun(['goto', `${sharedBaseUrl}/error.html`], { session: SHARED_SESSION });
    await pwRun(['run-code', 'async page => { await page.waitForTimeout(500); }'], { session: SHARED_SESSION });
    const errors = await pwRun(['console', 'error'], { session: SHARED_SESSION });
    assert.ok(errors.includes('intentional-test-error'), `console should list the thrown error, got: ${errors}`);
  });

  // T19.3: highlight
  it('T19.3 highlight marks an element and can be hidden again', async () => {
    await pwRun(['goto', `${sharedBaseUrl}/basic.html`], { session: SHARED_SESSION });
    const shown = await pwRun(['highlight', '#heading'], { session: SHARED_SESSION });
    assert.ok(shown.includes('Highlighted'), `highlight should confirm, got: ${shown}`);
    await pwRun(['highlight', '--hide'], { session: SHARED_SESSION });
  });
});

describe('T21: Error Handling & Edge Cases', () => {
  before(async () => { await ensureReady(); });

  after(async () => {
    await pwClose(SHARED_SESSION);
    if (sharedFixtureServer) await sharedFixtureServer.stop();
  });

  // T21.1: Command on about:blank
  it('T21.1 snapshot on a blank page works and says so', async () => {
    await pwRun(['goto', 'about:blank'], { session: SHARED_SESSION });
    const output = await pwRun(['snapshot'], { session: SHARED_SESSION });
    assert.ok(output.includes('Page URL: about:blank'), `snapshot should report the blank page, got: ${output}`);
  });

  // T21.2: Stale ref after navigation
  it('T21.2 stale ref after navigation gives error', async () => {
    await pwRun(['goto', `${sharedBaseUrl}/form.html`], { session: SHARED_SESSION });
    const snap = await pwRun(['snapshot'], { session: SHARED_SESSION, raw: true });
    const ref = snap.match(/button "Submit" \[ref=(\w+)\]/)[1];
    await pwRun(['goto', `${sharedBaseUrl}/basic.html`], { session: SHARED_SESSION });
    const out = await pwRun(['click', ref], { session: SHARED_SESSION, expectFailure: true });
    assert.ok(out.startsWith('### Error') && out.includes(`Ref ${ref} not found`), `stale ref should be rejected, got: ${out}`);
  });

  // T21.3: Invalid URL
  it('T21.3 goto with invalid URL reports a navigation error', async () => {
    const output = await pwRun(['goto', 'not-a-valid-url-at-all'], { session: SHARED_SESSION, expectFailure: true });
    assert.ok(output.startsWith('### Error') && output.includes('net::ERR_'), `invalid URL should give a net error, got: ${output}`);
  });

  // T21.4: Unreachable page
  it('T21.4 unreachable page reports connection refused', async () => {
    const port = await freePort();
    const output = await pwRun(['goto', `http://127.0.0.1:${port}/`], { session: SHARED_SESSION, expectFailure: true });
    assert.ok(output.includes('net::ERR_CONNECTION_REFUSED'), `unreachable page should be refused, got: ${output}`);
  });

  // T21.5: close then command
  it('T21.5 command after close gives a clear not-open error', async () => {
    await pwRun(['close'], { session: SHARED_SESSION });
    const output = await pwRun(['eval', 'document.title'], { session: SHARED_SESSION, expectFailure: true });
    assert.ok(output.includes('is not open'), `command after close should say the browser is not open, got: ${output}`);
  });

  // T21.6: Concurrent sessions
  it('T21.6 two named sessions run simultaneously', async () => {
    const sessY = uniqueSession('concY');
    try {
      await pwRun(['open', `${sharedBaseUrl}/basic.html`], { session: SHARED_SESSION });
      await pwRun(['open', `${sharedBaseUrl}/form.html`], { session: sessY });
      const titleX = await pwEval('document.title', { session: SHARED_SESSION });
      const titleY = await pwEval('document.title', { session: sessY });
      assert.equal(titleX, 'Basic Test Page');
      assert.equal(titleY, 'Form Test Page');
    } finally {
      await pwClose(sessY);
    }
  });

  // T21.7: Very large page with snapshot
  it('T21.7 snapshot on very large page does not crash', async () => {
    await pwRun(['goto', `${sharedBaseUrl}/large.html`], { session: SHARED_SESSION });
    const output = await pwRun(['snapshot'], { session: SHARED_SESSION, raw: true });
    assert.ok(output.includes('Generated paragraph number 499'), 'snapshot of the large page should include its last paragraph');
  });

  // T21.8: Binary file download (playwright-cli saves a clicked download into its .playwright-cli dir)
  it('T21.8 download saves file', async () => {
    await pwRun(['goto', `${sharedBaseUrl}/download.html`], { session: SHARED_SESSION });
    const output = await pwRun(['click', '#download-link'], { session: SHARED_SESSION });
    const m = output.match(/Downloaded file test-file\.txt to "([^"]+)"/);
    assert.ok(m, `click should report the downloaded file, got: ${output}`);
    const saved = path.join(pwWorkDir(), m[1]);
    const expected = fs.readFileSync(path.join(__dirname, 'fixtures', 'html', 'test-file.txt'));
    assert.deepEqual(fs.readFileSync(saved), expected, 'downloaded file should match the served file');
  });
});
