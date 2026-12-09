/**
 * T10: Session Management E2E tests
 * T11: Cookies & Storage E2E tests
 * T12: Tabs & Frames E2E tests
 * T13: JavaScript Evaluation E2E tests
 * Requires playwright-cli installed globally and a local HTTP fixture server (headless).
 *
 * Removed cases:
 *   T10.3 commands without --session use default -- asserted nothing; the harness always names a
 *     session on purpose so a test can never touch the default session (possibly the owner's).
 *   T10.6 state list -- agent-browser's managed saved-state store; playwright-cli state-save/load
 *     work on plain files (covered by T10.4 and T10.5).
 *   T10.7 state clear -- same agent-browser saved-state store.
 *   T13.4 eval -b executes base64-encoded JS -- agent-browser-only eval flag; playwright-cli passes
 *     the expression as an argument without a shell, so T13.3 and T13.5 need no base64 either.
 * Mapped, not removed: T12.7 and T12.8 (frame switching) read the iframe through the snapshot,
 * which playwright-cli expands across frames, and through eval on the iframe document.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  createFixtureServer,
  pwRun,
  pwEval,
  pwClose,
  uniqueSession,
} from './helpers/playwright-cli-harness.js';

describe('T10: Session Management', () => {
  let baseUrl;
  let fixtureServer;
  const SESS_A = uniqueSession('sessA');
  const SESS_B = uniqueSession('sessB');
  const files = [];
  const tmpFile = (name) => {
    const f = path.join(os.tmpdir(), `pw-${name}-${Date.now()}.json`);
    files.push(f);
    return f;
  };

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
  });

  after(async () => {
    await pwClose(SESS_A);
    await pwClose(SESS_B);
    await fixtureServer.stop();
    for (const f of files) { try { fs.unlinkSync(f); } catch { /* never created */ } }
  });

  // T10.1: Named sessions are isolated
  it('T10.1 named sessions are isolated (cookies not shared)', async () => {
    await pwRun(['open', `${baseUrl}/storage.html`], { session: SESS_A });
    await pwRun(['cookie-set', 'test-cookie', 'session-a-val'], { session: SESS_A });
    await pwRun(['open', `${baseUrl}/storage.html`], { session: SESS_B });
    const cookiesA = await pwRun(['cookie-list'], { session: SESS_A, raw: true });
    const cookiesB = await pwRun(['cookie-list'], { session: SESS_B, raw: true });
    assert.ok(cookiesA.includes('test-cookie=session-a-val'), `session A should hold its cookie, got: ${cookiesA}`);
    assert.ok(!cookiesB.includes('session-a-val'), `session B should not see session A cookies, got: ${cookiesB}`);
  });

  // T10.2: session list
  it('T10.2 list shows active sessions', async () => {
    const list = await pwRun(['list'], { session: SESS_A });
    assert.ok(list.includes(SESS_A) && list.includes(SESS_B), `list should show both sessions, got: ${list}`);
  });

  // T10.4: state save
  it('T10.4 state-save creates a state file holding the session cookies', async () => {
    const statePath = tmpFile('state');
    await pwRun(['state-save', statePath], { session: SESS_A });
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const names = state.cookies.map((c) => c.name);
    assert.ok(names.includes('test-cookie') && names.includes('initial-cookie'), `state should hold the cookies, got: ${names}`);
  });

  // T10.5: state load
  it('T10.5 state-load restores saved state into another session', async () => {
    const statePath = tmpFile('state-load');
    await pwRun(['state-save', statePath], { session: SESS_A });
    await pwRun(['cookie-clear'], { session: SESS_B });
    assert.ok(!(await pwRun(['cookie-list'], { session: SESS_B, raw: true })).includes('test-cookie'), 'precondition: B has no cookie');
    await pwRun(['state-load', statePath], { session: SESS_B });
    const cookiesB = await pwRun(['cookie-list'], { session: SESS_B, raw: true });
    assert.ok(cookiesB.includes('test-cookie=session-a-val'), `session B should have the loaded cookie, got: ${cookiesB}`);
  });
});

describe('T11: Cookies & Storage', () => {
  let baseUrl;
  let fixtureServer;
  const SESS = uniqueSession('cookie');

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
    await pwRun(['open', `${baseUrl}/storage.html`], { session: SESS });
  });

  after(async () => {
    await pwClose(SESS);
    await fixtureServer.stop();
  });

  const run = (args) => pwRun(args, { session: SESS, raw: true });

  // T11.1: cookies list
  it('T11.1 cookie-list lists current page cookies', async () => {
    await pwRun(['goto', `${baseUrl}/storage.html`], { session: SESS });
    const cookies = await run(['cookie-list']);
    assert.ok(cookies.includes('initial-cookie=value1'), `should list the page's cookie, got: ${cookies}`);
  });

  // T11.2: cookie-set
  it('T11.2 cookie-set creates a new cookie', async () => {
    await run(['cookie-set', 'test-name', 'test-val']);
    assert.ok((await run(['cookie-list'])).includes('test-name=test-val'));
    assert.equal(await pwEval('document.cookie.includes("test-name=test-val")', { session: SESS }), true,
      'the page should see the cookie');
    assert.ok((await run(['cookie-get', 'test-name'])).startsWith('test-name=test-val'));
  });

  // T11.2b: cookie-delete
  it('T11.2b cookie-delete removes one cookie', async () => {
    await run(['cookie-delete', 'test-name']);
    const cookies = await run(['cookie-list']);
    assert.ok(!cookies.includes('test-name'), 'deleted cookie should be gone');
    assert.ok(cookies.includes('initial-cookie'), 'other cookies should stay');
  });

  // T11.3: cookie-clear
  it('T11.3 cookie-clear removes all cookies', async () => {
    await run(['cookie-set', 'test-name', 'test-val']);
    await run(['cookie-clear']);
    const cookies = await run(['cookie-list']);
    assert.ok(!cookies.includes('test-name') && !cookies.includes('initial-cookie'), `cookies should be cleared, got: ${cookies}`);
  });

  // T11.4: localstorage-set
  it('T11.4 localstorage-set stores a value', async () => {
    await pwRun(['goto', `${baseUrl}/storage.html`], { session: SESS });
    await run(['localstorage-set', 'mykey', 'myval']);
    assert.equal(await pwEval('localStorage.getItem("mykey")', { session: SESS }), 'myval');
  });

  // T11.5: localstorage-get
  it('T11.5 localstorage-get retrieves specific key', async () => {
    await run(['localstorage-set', 'getkey', 'getval']);
    assert.equal(await run(['localstorage-get', 'getkey']), 'getkey=getval');
  });

  // T11.6: localstorage-list
  it('T11.6 localstorage-list lists all items', async () => {
    const all = await run(['localstorage-list']);
    assert.ok(all.includes('initial-key=initial-value') && all.includes('getkey=getval'), `got: ${all}`);
  });

  // T11.6b: localstorage-delete
  it('T11.6b localstorage-delete removes one key', async () => {
    await run(['localstorage-delete', 'getkey']);
    assert.equal(await pwEval('localStorage.getItem("getkey")', { session: SESS }), null);
    assert.equal(await pwEval('localStorage.getItem("mykey")', { session: SESS }), 'myval');
  });

  // T11.7: localstorage-clear
  it('T11.7 localstorage-clear empties localStorage', async () => {
    await run(['localstorage-clear']);
    assert.equal(await pwEval('localStorage.length', { session: SESS }), 0);
  });

  // T11.8: sessionstorage operations
  it('T11.8 sessionstorage operations work', async () => {
    await run(['sessionstorage-set', 'skey', 'sval']);
    assert.equal(await pwEval('sessionStorage.getItem("skey")', { session: SESS }), 'sval');
    assert.equal(await run(['sessionstorage-get', 'skey']), 'skey=sval');
    assert.ok((await run(['sessionstorage-list'])).includes('session-key=session-value'));
    await run(['sessionstorage-delete', 'skey']);
    assert.equal(await pwEval('sessionStorage.getItem("skey")', { session: SESS }), null);
    await run(['sessionstorage-clear']);
    assert.equal(await pwEval('sessionStorage.length', { session: SESS }), 0);
  });
});

describe('T12: Tabs & Frames', () => {
  let baseUrl;
  let fixtureServer;
  const SESS = uniqueSession('tabs');

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
    await pwRun(['open', `${baseUrl}/basic.html`], { session: SESS });
  });

  after(async () => {
    await pwClose(SESS);
    await fixtureServer.stop();
  });

  const tabs = async () => (await pwRun(['tab-list'], { session: SESS, raw: true })).split('\n');

  // T12.1: tab new
  it('T12.1 tab-new opens new empty tab', async () => {
    await pwRun(['tab-new'], { session: SESS });
    const list = await tabs();
    assert.equal(list.length, 2, `should have 2 tabs, got: ${list.join(' | ')}`);
    assert.ok(list[1].includes('(current)'), 'the new tab should be current');
    assert.equal(await pwEval('location.href', { session: SESS }), 'about:blank');
  });

  // T12.2: tab new with URL
  it('T12.2 tab-new with URL opens URL in new tab', async () => {
    await pwRun(['tab-new', `${baseUrl}/form.html`], { session: SESS });
    assert.equal((await tabs()).length, 3);
    assert.ok((await pwEval('location.href', { session: SESS })).endsWith('/form.html'), 'new tab should load URL');
  });

  // T12.3: tab list
  it('T12.3 tab-list shows all open tabs', async () => {
    const list = await tabs();
    assert.equal(list.length, 3);
    assert.ok(list[0].includes('/basic.html') && list[2].includes('/form.html'), `got: ${list.join(' | ')}`);
  });

  // T12.4: tab switch
  it('T12.4 tab-select changes active tab', async () => {
    await pwRun(['tab-select', '0'], { session: SESS });
    assert.ok((await tabs())[0].includes('(current)'));
    assert.ok((await pwEval('location.href', { session: SESS })).endsWith('/basic.html'), 'commands should now act on tab 0');
  });

  // T12.5: tab close
  it('T12.5 tab-close closes current tab', async () => {
    await pwRun(['tab-close'], { session: SESS });
    const list = await tabs();
    assert.equal(list.length, 2);
    assert.ok(!list.some((l) => l.includes('/basic.html')), `the closed tab should be gone, got: ${list.join(' | ')}`);
  });

  // T12.6: tab close specific index
  it('T12.6 tab-close with index closes specific tab', async () => {
    await pwRun(['tab-new', `${baseUrl}/large.html`], { session: SESS });
    assert.equal((await tabs()).length, 3);
    await pwRun(['tab-close', '2'], { session: SESS });
    const list = await tabs();
    assert.equal(list.length, 2);
    assert.ok(!list.some((l) => l.includes('/large.html')), `the closed tab should be gone, got: ${list.join(' | ')}`);
    assert.ok(list.some((l) => l.includes('/form.html')), 'the other tabs should stay');
  });

  // T12.7: iframe content
  it('T12.7 iframe content is reachable through the snapshot and its document', async () => {
    await pwRun(['goto', `${baseUrl}/iframe.html`], { session: SESS });
    const snap = await pwRun(['snapshot'], { session: SESS, raw: true });
    assert.ok(snap.includes('heading "Main Frame"') && snap.includes('heading "Hello Test"'),
      `snapshot should cover the main frame and the iframe, got: ${snap}`);
    const frameTitle = await pwEval('document.getElementById("test-iframe").contentDocument.title', { session: SESS });
    assert.equal(frameTitle, 'Basic Test Page');
  });

  // T12.8: main frame
  it('T12.8 the main frame stays the page document', async () => {
    assert.equal(await pwEval('document.title', { session: SESS }), 'Iframe Test Page');
  });
});

describe('T13: JavaScript Evaluation', () => {
  let baseUrl;
  let fixtureServer;
  const SESS = uniqueSession('eval');

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
    await pwRun(['open', `${baseUrl}/basic.html`], { session: SESS });
  });

  after(async () => {
    await pwClose(SESS);
    await fixtureServer.stop();
  });

  // T13.1: eval document.title (raw eval prints the JSON-encoded value)
  it('T13.1 eval returns document.title', async () => {
    const title = await pwRun(['eval', 'document.title'], { session: SESS, raw: true });
    assert.equal(title, '"Basic Test Page"');
  });

  // T13.2: eval arithmetic
  it('T13.2 eval returns arithmetic result', async () => {
    const result = await pwRun(['eval', '1+1'], { session: SESS, raw: true });
    assert.equal(result, '2', 'should return 2');
  });

  // T13.3: eval complex JS
  it('T13.3 eval executes complex JavaScript', async () => {
    const count = await pwEval('document.querySelectorAll("*").length', { session: SESS });
    assert.ok(count > 0, `should return element count > 0, got: ${count}`);
  });

  // T13.5: eval DOM mutation
  it('T13.5 eval DOM mutation persists', async () => {
    await pwRun(['eval', "document.body.style.background='red'"], { session: SESS });
    const bg = await pwEval('document.body.style.background', { session: SESS });
    assert.ok(bg.includes('red'), `background should be red, got: ${bg}`);
  });
});
