/**
 * T14: Network Interception E2E tests
 * T16: Semantic Locators E2E tests
 * T17: Browser Settings E2E tests
 * T18: Dialogs E2E tests
 * Requires playwright-cli installed globally and a local HTTP fixture server (headless).
 *
 * Removed cases (agent-browser-only product feature, no playwright-cli counterpart):
 *   T15.1 diff snapshot -- agent-browser snapshot diffing.
 *   T15.2 diff snapshot --baseline -- agent-browser snapshot diffing against a baseline file.
 *   T15.3 diff screenshot --baseline -- agent-browser screenshot diffing.
 *   T15.4 diff url -- agent-browser two-URL page diff.
 * Mapped, not removed: playwright-cli has no abort/semantic-find/set commands, so T14.1 uses
 * route --status, T16 uses the getBy* locator targets playwright-cli accepts, and T17 uses resize,
 * network-state-set, open --device and run-code (emulateMedia, setGeolocation, setHTTPCredentials,
 * setExtraHTTPHeaders). Each now asserts the observable browser effect.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  createFixtureServer,
  pwRun,
  pwEval,
  pwCode,
  pwClose,
  uniqueSession,
} from './helpers/playwright-cli-harness.js';

describe('T14: Network Interception', () => {
  let baseUrl;
  let fixtureServer;
  const SESS = uniqueSession('net');

  // Fetch /api/data from the page; resolves {status, text}, or {error} when the request is blocked
  const fetchApi = () => pwCode(`return await page.evaluate(async () => {
    try { const r = await fetch("/api/data"); return { status: r.status, text: await r.text() }; }
    catch (e) { return { error: String(e) }; }
  });`, { session: SESS });

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
    await pwRun(['open', `${baseUrl}/basic.html`], { session: SESS });
  });

  after(async () => {
    await pwClose(SESS);
    await fixtureServer.stop();
  });

  // T14.1: route a request to an error status
  it('T14.1 route with a status answers requests with that status', async () => {
    assert.equal((await fetchApi()).status, 200, 'precondition: the real endpoint answers 200');
    await pwRun(['route', `${baseUrl}/api/data`, '--status=503'], { session: SESS });
    const blocked = await fetchApi();
    assert.equal(blocked.status, 503, `routed request should get the routed status, got: ${JSON.stringify(blocked)}`);
    await pwRun(['unroute'], { session: SESS });
  });

  // T14.2: route --body
  it('T14.2 route with body mocks response', async () => {
    await pwRun(['route', `${baseUrl}/api/data`, '--body={"mocked":true}', '--content-type=application/json'], { session: SESS });
    const listed = await pwRun(['route-list'], { session: SESS });
    assert.ok(listed.includes(`${baseUrl}/api/data`), `route-list should show the route, got: ${listed}`);
    const res = await fetchApi();
    assert.deepEqual(JSON.parse(res.text), { mocked: true });
    await pwRun(['unroute'], { session: SESS });
  });

  // T14.3: unroute
  it('T14.3 unroute removes routes', async () => {
    await pwRun(['route', `${baseUrl}/api/data`, '--body={"mocked":true}'], { session: SESS });
    const out = await pwRun(['unroute'], { session: SESS });
    assert.ok(out.includes('Removed all 1 route'), `unroute should remove the route, got: ${out}`);
    const res = await fetchApi();
    assert.equal(JSON.parse(res.text).real, true, 'after unroute the real endpoint answers again');
  });

  // T14.4: requests
  it('T14.4 requests shows tracked requests', async () => {
    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESS });
    await fetchApi();
    const requests = await pwRun(['requests'], { session: SESS });
    assert.ok(requests.includes(`[GET] ${baseUrl}/api/data => [200]`), `requests should list the fetch, got: ${requests}`);
  });

  // T14.5: requests --filter
  it('T14.5 requests with filter', async () => {
    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESS });
    await fetchApi();
    const filtered = await pwRun(['requests', '--static', '--filter=api'], { session: SESS });
    assert.ok(filtered.includes('/api/data'), `filter should keep /api/data, got: ${filtered}`);
    assert.ok(!filtered.includes('basic.html'), `filter should drop other requests, got: ${filtered}`);
  });
});

describe('T16: Semantic Locators', () => {
  let baseUrl;
  let fixtureServer;
  const SESS = uniqueSession('find');
  const value = (id) => pwEval(`document.getElementById("${id}").value`, { session: SESS });

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
    await pwRun(['open', `${baseUrl}/form.html`], { session: SESS });
  });

  after(async () => {
    await pwClose(SESS);
    await fixtureServer.stop();
  });

  const reloadForm = () => pwRun(['goto', `${baseUrl}/form.html`], { session: SESS });
  const submitted = () => pwEval('document.getElementById("result").textContent', { session: SESS });

  // T16.1: by text
  it('T16.1 getByText locates element by visible text', async () => {
    await reloadForm();
    await pwRun(['click', "getByText('Submit')"], { session: SESS });
    assert.equal(await submitted(), 'submitted');
  });

  // T16.2: by label
  it('T16.2 getByLabel locates input by label', async () => {
    await reloadForm();
    await pwRun(['fill', "getByLabel('Name')", 'test-name'], { session: SESS });
    assert.equal(await value('name-input'), 'test-name');
  });

  // T16.3: by role
  it('T16.3 getByRole locates element by ARIA role', async () => {
    await reloadForm();
    await pwRun(['click', "getByRole('button', { name: 'Submit' })"], { session: SESS });
    assert.equal(await submitted(), 'submitted');
  });

  // T16.4: by placeholder
  it('T16.4 getByPlaceholder locates input by placeholder', async () => {
    await reloadForm();
    await pwRun(['fill', "getByPlaceholder('Enter name')", 'test-placeholder'], { session: SESS });
    assert.equal(await value('name-input'), 'test-placeholder');
  });

  // T16.5: by test id
  it('T16.5 getByTestId locates by data-testid', async () => {
    await reloadForm();
    await pwRun(['click', "getByTestId('submit-btn')"], { session: SESS });
    assert.equal(await submitted(), 'submitted');
  });

  // T16.6: first match
  it('T16.6 locator(...).first() matches the first element', async () => {
    await pwRun(['goto', `${baseUrl}/large.html`], { session: SESS });
    const out = await pwRun(['snapshot', "locator('.item').first()"], { session: SESS, raw: true });
    assert.ok(out.includes('Item 1') && !out.includes('Item 2'), `should hold only the first item, got: ${out}`);
  });

  // T16.7: nth match
  it('T16.7 locator(...).nth(2) matches a specific index', async () => {
    await pwRun(['goto', `${baseUrl}/large.html`], { session: SESS });
    const out = await pwRun(['snapshot', "locator('.item').nth(2)"], { session: SESS, raw: true });
    assert.ok(out.includes('Item 3') && !out.includes('Item 2') && !out.includes('Item 4'), `should hold only the third item, got: ${out}`);
  });
});

describe('T17: Browser Settings', () => {
  let baseUrl;
  let fixtureServer;
  const SESS = uniqueSession('settings');
  const DEVICE_SESS = uniqueSession('device');

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
    await pwRun(['open', `${baseUrl}/basic.html`], { session: SESS });
  });

  after(async () => {
    await pwClose(SESS);
    await pwClose(DEVICE_SESS);
    await fixtureServer.stop();
  });

  // T17.1: viewport
  it('T17.1 resize changes dimensions', async () => {
    await pwRun(['resize', '800', '600'], { session: SESS });
    assert.equal(await pwEval('window.innerWidth', { session: SESS }), 800);
    assert.equal(await pwEval('window.innerHeight', { session: SESS }), 600);
  });

  // T17.2: device emulation (set at open time in playwright-cli, so it gets its own session)
  it('T17.2 device emulation makes the page see a mobile device', async () => {
    await pwRun(['open', `${baseUrl}/basic.html`, '--device=iPhone 14'], { session: DEVICE_SESS });
    const ua = await pwEval('navigator.userAgent', { session: DEVICE_SESS });
    assert.ok(ua.includes('iPhone'), `user agent should be an iPhone, got: ${ua}`);
    assert.ok(await pwEval('navigator.maxTouchPoints', { session: DEVICE_SESS }) > 0, 'device should be touch-capable');
  });

  // T17.3: dark color scheme
  it('T17.3 emulating a dark color scheme activates dark mode', async () => {
    const dark = '(matchMedia("(prefers-color-scheme: dark)").matches)';
    assert.equal(await pwEval(dark, { session: SESS }), false, 'precondition: light by default');
    await pwCode('await page.emulateMedia({ colorScheme: "dark" });', { session: SESS });
    assert.equal(await pwEval(dark, { session: SESS }), true, 'dark mode should be active');
    await pwCode('await page.emulateMedia({ colorScheme: null });', { session: SESS });
  });

  // T17.4: offline on
  it('T17.4 network-state-set offline disables network', async () => {
    try {
      await pwRun(['network-state-set', 'offline'], { session: SESS });
      const out = await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESS, expectFailure: true });
      assert.ok(out.includes('net::ERR_INTERNET_DISCONNECTED'), `navigation should fail offline, got: ${out}`);
    } finally {
      await pwRun(['network-state-set', 'online'], { session: SESS });
    }
  });

  // T17.5: offline off
  it('T17.5 network-state-set online restores network', async () => {
    await pwRun(['network-state-set', 'online'], { session: SESS });
    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESS });
    assert.equal(await pwEval('document.title', { session: SESS }), 'Basic Test Page', 'network should be restored');
  });

  // T17.6: geolocation
  it('T17.6 geolocation can be set', async () => {
    const pos = await pwCode(`
      await page.context().grantPermissions(["geolocation"]);
      await page.context().setGeolocation({ latitude: 37.7, longitude: -122.4 });
      return await page.evaluate(() => new Promise((res, rej) =>
        navigator.geolocation.getCurrentPosition(p => res([p.coords.latitude, p.coords.longitude]), e => rej(e.message))));`,
    { session: SESS });
    assert.deepEqual(pos, [37.7, -122.4]);
  });

  // T17.7: HTTP credentials
  it('T17.7 HTTP credentials answer a basic-auth challenge', async () => {
    const status = (url) => pwCode(`return (await page.request.get(${JSON.stringify(url)})).status();`, { session: SESS });
    assert.equal(await status(`${baseUrl}/auth`), 401, 'precondition: /auth challenges without credentials');
    await pwCode('await page.context().setHTTPCredentials({ username: "user", password: "pass" });', { session: SESS });
    await pwRun(['goto', `${baseUrl}/auth`], { session: SESS });
    assert.equal(await pwEval('document.body.innerText', { session: SESS }), 'authorized');
    await pwCode('await page.context().setHTTPCredentials(null);', { session: SESS });
  });

  // T17.8: extra headers
  it('T17.8 extra headers are sent with requests', async () => {
    await pwCode('await page.context().setExtraHTTPHeaders({ "X-Custom": "val" });', { session: SESS });
    try {
      await pwRun(['goto', `${baseUrl}/echo-headers`], { session: SESS });
      const headers = JSON.parse(await pwEval('document.body.innerText', { session: SESS }));
      assert.equal(headers['x-custom'], 'val');
    } finally {
      await pwCode('await page.context().setExtraHTTPHeaders({});', { session: SESS });
    }
  });
});

describe('T18: Dialogs', () => {
  let baseUrl;
  let fixtureServer;
  const SESS = uniqueSession('dialog');
  const text = (id) => pwEval(`document.getElementById("${id}").textContent`, { session: SESS });

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
    await pwRun(['open', `${baseUrl}/dialog.html`], { session: SESS });
  });

  after(async () => {
    await pwClose(SESS);
    await fixtureServer.stop();
  });

  // T18.1: dialog accept
  it('T18.1 dialog-accept dismisses alert', async () => {
    const out = await pwRun(['click', '#alert-btn'], { session: SESS });
    assert.ok(out.includes('"alert" dialog with message "test-alert"'), `click should leave the alert pending, got: ${out}`);
    await pwRun(['dialog-accept'], { session: SESS });
    // The page is usable again once the alert is handled
    assert.equal(await pwEval('document.title', { session: SESS }), 'Dialog Test Page');
  });

  // T18.2: dialog dismiss
  it('T18.2 dialog-dismiss cancels confirm', async () => {
    await pwRun(['click', '#confirm-btn'], { session: SESS });
    await pwRun(['dialog-dismiss'], { session: SESS });
    assert.equal(await text('confirm-result'), 'no');
  });

  // T18.2b: dialog accept on confirm
  it('T18.2b dialog-accept confirms confirm', async () => {
    await pwRun(['click', '#confirm-btn'], { session: SESS });
    await pwRun(['dialog-accept'], { session: SESS });
    assert.equal(await text('confirm-result'), 'yes');
  });

  // T18.3: dialog accept with text for prompt
  it('T18.3 dialog-accept with text input for prompt', async () => {
    await pwRun(['click', '#prompt-btn'], { session: SESS });
    await pwRun(['dialog-accept', 'hello-input'], { session: SESS });
    assert.equal(await text('prompt-result'), 'hello-input');
  });
});
