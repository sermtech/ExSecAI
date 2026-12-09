import { test } from 'node:test';
import assert from 'node:assert';
import { resolveBindHosts, assertNetworkExposureAllowed } from '../scripts/dashboard/server/lib/bind-hosts.js';

/**
 * Which interface each listener takes.
 *
 * Binding HTTP to loopback makes http://<lan-ip>:3001 unreachable, which is the
 * point -- the LAN is served over HTTPS instead. The hazard is that HTTPS is
 * OPTIONAL: httpsServer only exists when the cert pair loads. Binding HTTP to
 * loopback with no HTTPS listener leaves NO network-reachable listener at all,
 * so the dashboard boots fine and is simply gone from every other device.
 * The httpsEnabled=false case below is the one that prevents that lockout.
 */

test('default HOST is loopback for both listeners (security default)', () => {
  assert.deepStrictEqual(
    resolveBindHosts({ httpsEnabled: true, env: {} }),
    { httpHost: '127.0.0.1', httpsHost: '127.0.0.1' }
  );
  assert.deepStrictEqual(
    resolveBindHosts({ httpsEnabled: false, env: {} }),
    { httpHost: '127.0.0.1', httpsHost: '127.0.0.1' }
  );
});

test('HTTPS enabled with HOST=0.0.0.0: HTTP retreats to loopback, HTTPS keeps the network', () => {
  assert.deepStrictEqual(
    resolveBindHosts({ httpsEnabled: true, env: { HOST: '0.0.0.0' } }),
    { httpHost: '127.0.0.1', httpsHost: '0.0.0.0' }
  );
});

test('HTTPS DISABLED with HOST=0.0.0.0: HTTP stays on HOST -- no lockout', () => {
  assert.deepStrictEqual(
    resolveBindHosts({ httpsEnabled: false, env: { HOST: '0.0.0.0' } }),
    { httpHost: '0.0.0.0', httpsHost: '0.0.0.0' }
  );
});

test('HTTPS disabled with a custom HOST: HTTP follows HOST, not loopback', () => {
  assert.deepStrictEqual(
    resolveBindHosts({ httpsEnabled: false, env: { HOST: '10.0.0.99' } }),
    { httpHost: '10.0.0.99', httpsHost: '10.0.0.99' }
  );
});

test('HOST sets the HTTPS interface; HTTP still retreats when HTTPS is up', () => {
  assert.deepStrictEqual(
    resolveBindHosts({ httpsEnabled: true, env: { HOST: '10.0.0.99' } }),
    { httpHost: '127.0.0.1', httpsHost: '10.0.0.99' }
  );
});

test('explicit HTTP_HOST wins over the loopback retreat', () => {
  assert.deepStrictEqual(
    resolveBindHosts({ httpsEnabled: true, env: { HTTP_HOST: '0.0.0.0' } }),
    { httpHost: '0.0.0.0', httpsHost: '127.0.0.1' }
  );
});

test('explicit HTTP_HOST wins over HOST too', () => {
  assert.deepStrictEqual(
    resolveBindHosts({ httpsEnabled: true, env: { HOST: '10.0.0.99', HTTP_HOST: '127.0.0.1' } }),
    { httpHost: '127.0.0.1', httpsHost: '10.0.0.99' }
  );
});

// An env var set to the empty string is how a .bat file spells "unset". Treating
// it as an explicit choice would bind HTTP to '' and the no-lockout rule would
// silently stop applying.
test('an empty HTTP_HOST is not a choice', () => {
  assert.deepStrictEqual(
    resolveBindHosts({ httpsEnabled: false, env: { HOST: '', HTTP_HOST: '' } }),
    { httpHost: '127.0.0.1', httpsHost: '127.0.0.1' }
  );
});

// IPv4 ONLY (owner decision 2026-10-25): the app listens on IPv4 and every same-box
// caller dials 127.0.0.1. An IPv6 bind would silently move the app onto a family
// nothing dials, so it is refused at boot, naming the variable.
test('an IPv6 HOST is refused, naming the variable', () => {
  assert.throws(() => resolveBindHosts({ httpsEnabled: true, env: { HOST: '::' } }), /HOST "::" is not an IPv4 address/);
  assert.throws(() => resolveBindHosts({ httpsEnabled: false, env: { HOST: '::1' } }), /HOST/);
});

test('an IPv6 HTTP_HOST is refused, naming the variable', () => {
  assert.throws(() => resolveBindHosts({ httpsEnabled: true, env: { HTTP_HOST: '::1' } }), /HTTP_HOST "::1" is not an IPv4 address/);
});

test('a hostname is refused too: "localhost" resolves to ::1 first on this machine', () => {
  assert.throws(() => resolveBindHosts({ httpsEnabled: true, env: { HOST: 'localhost' } }), /HOST "localhost" is not an IPv4 address/);
});

// Network exposure guard: a shell-capable dashboard must not listen beyond loopback
// without a login or an explicit opt-in.
test('exposure: loopback hosts need nothing', () => {
  assertNetworkExposureAllowed({ hosts: ['127.0.0.1', '127.0.0.5'], env: {} });
});

test('exposure: a non-loopback host with no password and no opt-in throws, naming the host and the fixes', () => {
  assert.throws(
    () => assertNetworkExposureAllowed({ hosts: ['127.0.0.1', '0.0.0.0'], env: {} }),
    (e) => /0\.0\.0\.0/.test(e.message) && /shell access/.test(e.message)
      && /DASHBOARD_PASS/.test(e.message) && /127\.0\.0\.1/.test(e.message) && /EXSECAI_ALLOW_OPEN_NETWORK=1/.test(e.message)
  );
  assert.throws(() => assertNetworkExposureAllowed({ hosts: ['10.0.0.99'], env: { DASHBOARD_PASS: '' } }), /10\.0\.0\.99/);
});

test('exposure: DASHBOARD_PASS allows a network bind', () => {
  assertNetworkExposureAllowed({ hosts: ['0.0.0.0'], env: { DASHBOARD_PASS: 'x' } });
});

test('exposure: only the exact opt-in value 1 allows an open bind', () => {
  assertNetworkExposureAllowed({ hosts: ['0.0.0.0'], env: { EXSECAI_ALLOW_OPEN_NETWORK: '1' } });
  assert.throws(() => assertNetworkExposureAllowed({ hosts: ['0.0.0.0'], env: { EXSECAI_ALLOW_OPEN_NETWORK: 'true' } }), /Refusing/);
});
