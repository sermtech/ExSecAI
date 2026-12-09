/**
 * T3: Core Navigation E2E tests (playwright-cli, headless).
 * Requires playwright-cli installed globally and a local HTTP fixture server.
 *
 * Removed cases: none.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  createFixtureServer,
  pwRun,
  pwEval,
  pwClose,
  uniqueSession,
} from './helpers/playwright-cli-harness.js';

const SESSION = uniqueSession('nav');

describe('T3: Core Navigation Commands', () => {
  let baseUrl;
  let fixtureServer;

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
    // Warm up the browser -- this is the slow part
    await pwRun(['open', `${baseUrl}/basic.html`], { session: SESSION });
  });

  after(async () => {
    await pwClose(SESSION);
    await fixtureServer.stop();
  });

  // T3.1: open <url> starts the named session on that URL; goto navigates it
  it('T3.1 open starts a session at the URL and goto navigates to a URL', async () => {
    const list = await pwRun(['list'], { session: SESSION });
    assert.ok(list.includes(SESSION), `session should be listed after open, got: ${list}`);
    assert.ok((await pwEval('location.href', { session: SESSION })).endsWith('/basic.html'));

    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESSION });
    const url = await pwEval('location.href', { session: SESSION });
    assert.ok(url.includes('/basic.html'), `expected URL to include /basic.html, got: ${url}`);
  });

  // T3.2: goto with explicit http:// navigates correctly
  it('T3.2 goto with full URL navigates correctly', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESSION });
    const url = await pwEval('location.href', { session: SESSION });
    assert.ok(url.includes('/form.html'), `expected /form.html, got: ${url}`);
  });

  // T3.3: go-back / go-forward
  it('T3.3 go-back and go-forward navigate browser history', async () => {
    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESSION });
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESSION });

    await pwRun(['go-back'], { session: SESSION });
    const urlAfterBack = await pwEval('location.href', { session: SESSION });
    assert.ok(urlAfterBack.includes('/basic.html'),
      `expected /basic.html after go-back, got: ${urlAfterBack}`);

    await pwRun(['go-forward'], { session: SESSION });
    const urlAfterForward = await pwEval('location.href', { session: SESSION });
    assert.ok(urlAfterForward.includes('/form.html'),
      `expected /form.html after go-forward, got: ${urlAfterForward}`);
  });

  // T3.4: reload
  it('T3.4 reload refreshes the page', async () => {
    await pwRun(['goto', `${baseUrl}/dynamic`], { session: SESSION });
    const text1 = await pwEval('document.getElementById("ts").textContent', { session: SESSION });
    await new Promise((r) => setTimeout(r, 100));
    await pwRun(['reload'], { session: SESSION });
    const text2 = await pwEval('document.getElementById("ts").textContent', { session: SESSION });
    assert.notEqual(text1, text2, 'timestamp should change after reload');
  });

  // T3.5: close -- reuse the main session (no cold start needed)
  it('T3.5 close shuts the browser down and the session is gone', async () => {
    const out = await pwRun(['close'], { session: SESSION });
    assert.ok(out.includes('closed'), `close should report the browser closed, got: ${out}`);
    const list = await pwRun(['list'], { session: SESSION });
    assert.ok(!list.includes(SESSION), `closed session should not be listed, got: ${list}`);
    const after = await pwRun(['eval', '1+1'], { session: SESSION, expectFailure: true });
    assert.ok(after.includes('is not open'), `commands on a closed session should say it is not open, got: ${after}`);
  });

  // T3.6: close idempotent
  it('T3.6 close when no browser is running does not error', async () => {
    const idempotentSession = uniqueSession('noop');
    const out = await pwRun(['close'], { session: idempotentSession });
    assert.ok(out.includes('is not open'), `expected a clear not-open message, got: ${out}`);
  });
});
