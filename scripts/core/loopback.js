/**
 * ONE definition of "this hostname is a loopback literal", shared by the dashboard's Host
 * check (request-guard.js) and the local token's URL check (local-token.js).
 *
 * A loopback literal is the exact name "localhost", "[::1]", or a dotted IPv4 127.d.d.d
 * (four decimal octets 0-255, digits only). A DNS name that merely starts with "127." (such as
 * 127.attacker.example, which an attacker can point at 127.0.0.1) is NOT one.
 */

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** @param {string} hostname lower-case, no port; an IPv6 literal keeps its brackets */
export function isLoopbackHost(hostname) {
  const h = String(hostname).toLowerCase();
  if (h === 'localhost' || h === '[::1]') return true;
  const m = IPV4.exec(h);
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  return octets[0] === 127 && octets.every((o) => o <= 255);
}
