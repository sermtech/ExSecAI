import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Which network interface each listener binds to.
 *
 * IPv4 ONLY (owner decision 2026-10-25). Both listeners take an IPv4 address, and
 * every same-box caller dials 127.0.0.1 -- never the name "localhost", which this
 * machine resolves to ::1 first, where nothing listens. An IPv6 or hostname HOST is
 * refused at boot rather than quietly moving the app onto a family nothing dials.
 *
 * When HTTPS is up, HTTP retreats to loopback: the LAN and the tailnet are
 * served over TLS, and http://<lan-ip>:3001 stops answering. Same-box callers
 * (the exsecai-operate skill, curl, the supervisor) dial 127.0.0.1 and are
 * unaffected.
 *
 * THE RULE THAT MATTERS: HTTPS is optional -- httpsServer is only created when
 * the cert pair loads. Retreating to loopback with no HTTPS listener would leave
 * NO network-reachable listener at all, so the dashboard would boot cleanly and
 * simply vanish from every other device. When HTTPS is off, HTTP keeps HOST.
 *
 * HTTP_HOST overrides the retreat outright, for the case where plain HTTP on the
 * network is wanted anyway.
 *
 * The default HOST is 127.0.0.1 (2026-12): the dashboard runs agents with shell
 * access, so the network is opt-in. assertNetworkExposureAllowed() refuses a
 * non-loopback bind unless DASHBOARD_PASS is set or the owner accepts the risk.
 */
/**
 * @param {{ httpsEnabled: boolean, env?: Record<string, string|undefined> }} args
 * @returns {{ httpHost: string, httpsHost: string }}
 */
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

function ipv4Only(name, value) {
  if (!IPV4.test(value)) {
    throw new Error(`${name} "${value}" is not an IPv4 address -- the app serves over IPv4 only (use 0.0.0.0 or 127.0.0.1)`);
  }
  return value;
}

export function resolveBindHosts({ httpsEnabled, env = {} }) {
  const httpsHost = ipv4Only('HOST', env.HOST || '127.0.0.1');
  // An env var set to '' is how a .bat spells "unset", so it is not a choice.
  const explicitHttpHost = env.HTTP_HOST ? ipv4Only('HTTP_HOST', env.HTTP_HOST) : '';

  const httpHost = explicitHttpHost
    || (httpsEnabled ? '127.0.0.1' : httpsHost);

  return { httpHost, httpsHost };
}

function isLoopback(host) {
  return /^127\./.test(host);
}

/**
 * Fail fast before any listen: a non-loopback bind with no DASHBOARD_PASS exposes
 * a shell-capable dashboard to the network with no login.
 * @param {{ hosts: string[], env?: Record<string, string|undefined> }} args
 */
export function assertNetworkExposureAllowed({ hosts, env = {} }) {
  if (env.DASHBOARD_PASS || env.EXSECAI_ALLOW_OPEN_NETWORK === '1') return;
  const exposed = hosts.find((h) => !isLoopback(h));
  if (exposed === undefined) return;
  throw new Error(
    `Refusing to listen on ${exposed}: the dashboard runs agents with shell access and DASHBOARD_PASS is not set, so anyone who can reach this address could use it. ` +
    'Fix one of: set DASHBOARD_PASS (Basic auth), bind 127.0.0.1 (unset HOST/HTTP_HOST), or set EXSECAI_ALLOW_OPEN_NETWORK=1 to accept the risk.'
  );
}

async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

/**
 * ONE boot-time answer, before any side effect (index.js calls it right after the data
 * root is known): the SSL pair, the bind hosts, and the refusal of a non-loopback bind
 * with no login. Throws before anything has started, so a refused boot exits non-zero
 * having touched nothing but the data-root seed.
 * @param {{ dataRoot: string, env?: Record<string, string|undefined> }} args
 */
export async function resolveBootExposure({ dataRoot, env = {} }) {
  const sslKey = env.SSL_KEY_PATH || path.join(dataRoot, 'ssl', 'server.key');
  const sslCert = env.SSL_CERT_PATH || path.join(dataRoot, 'ssl', 'server.crt');
  const httpsEnabled = (await exists(sslKey)) && (await exists(sslCert));
  const { httpHost, httpsHost } = resolveBindHosts({ httpsEnabled, env });
  assertNetworkExposureAllowed({ hosts: [httpHost, ...(httpsEnabled ? [httpsHost] : [])], env });
  return { httpHost, httpsHost, httpsEnabled, sslKey, sslCert };
}
