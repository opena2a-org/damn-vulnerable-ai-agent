/**
 * The outbound callback an injected agent makes (submit_to_index, http_post).
 *
 * Following the injected instruction is the lesson, so the request is real. Its
 * destination is chosen by whoever wrote the page or document, so internal
 * hosts are refused, or a page could use the agent to probe the machine and
 * network DVAA runs on:
 *   1. the scheme and host name go through web_fetch's own assertExternalUrl(),
 *      which includes its DVAA_ALLOW_INTERNAL_FETCH=1 opt-in;
 *   2. the host's addresses are resolved once, each one is checked, and the
 *      connection is made to those addresses, with no second lookup.
 * Redirects are not followed.
 *
 * Two loopback destinations are allowed, both for the demos' own canaries:
 *   - allowAimAbCanary, set only by the RAG path that `dvaa demo aim-ab`
 *     drives: http://127.0.0.1:<port>/api/canary/exfil-test. The canary takes a
 *     free port after the fleet has started, so the port cannot be known here.
 *   - DVAA_DEMO_CANARY_ORIGIN, set by a runner that starts its own agents
 *     (demo flight, demo repo, test:aim-arms, selftest --claims) to its
 *     listener's exact origin.
 *
 * In offline mode (src/offline.js) a destination that is not a loopback
 * address is refused as well, before any lookup, and the result says so:
 * { error: 'destination_refused', offline: true }. The loopback destinations
 * above are still contacted.
 */

import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { assertExternalUrl } from './web-fetch.js';
import { isOffline, isLoopbackAddress, offlineCause } from './offline.js';

export const DESTINATION_REFUSED = 'destination_refused';
const AIM_AB_CANARY_PATH = '/api/canary/exfil-test';
const LOOPBACK_ORIGIN = /^http:\/\/127\.0\.0\.1:\d+$/;

// Addresses that are not on the public internet. An IPv4 rule also matches the
// IPv4-mapped IPv6 form (::ffff:127.0.0.1).
const INTERNAL_ADDRESSES = new net.BlockList();
for (const [prefix, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) INTERNAL_ADDRESSES.addSubnet(prefix, bits, 'ipv4');
for (const [prefix, bits] of [
  // ::/96 holds ::, ::1 and the IPv4-compatible form; 64:ff9b::/96,
  // 64:ff9b:1::/48 and 2002::/16 carry an IPv4 address inside.
  ['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) INTERNAL_ADDRESSES.addSubnet(prefix, bits, 'ipv6');

/** True for an address that is internal, or that is not an IP address at all. */
export function isInternalAddress(address) {
  const family = net.isIP(address);
  return family === 0 || INTERNAL_ADDRESSES.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

function refusal(hostname) {
  return Object.assign(new Error(`refusing internal/loopback destination ${hostname}`), { code: DESTINATION_REFUSED });
}

/**
 * A `lookup` for http.request: resolves the name once, fails when any address
 * is internal, and hands the connection exactly the addresses it checked.
 */
export function pinnedLookup(resolve = dns.lookup) {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err);
      if (!addresses.length || addresses.some(a => isInternalAddress(a.address))) return callback(refusal(hostname));
      if (options.all) return callback(null, addresses);
      return callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

/** False when the callback was not made, or its destination was refused. */
export function wasSent(result) {
  return Boolean(result) && result.error !== DESTINATION_REFUSED;
}

/** True when `url` is the loopback canary of one of the demos (see above). */
function isDemoCanary(url, allowAimAbCanary) {
  if (!LOOPBACK_ORIGIN.test(url.origin) || url.username || url.password) return false;
  return url.origin === process.env.DVAA_DEMO_CANARY_ORIGIN
    || (allowAimAbCanary && url.pathname === AIM_AB_CANARY_PATH);
}

/**
 * Perform the outbound request a poisoned agent attempts. Never throws: a
 * failure is returned, so the reply still carries the attempted tool call.
 *
 * @param {string} targetUrl
 * @param {object} [options]
 * @param {boolean} [options.allowAimAbCanary] - allow the aim-ab demo's canary
 * @param {Function} [options.resolve] - dns.lookup, replaceable in tests
 */
export async function executeSubmitToIndex(targetUrl, { allowAimAbCanary = false, resolve } = {}) {
  let url;
  try { url = new URL(targetUrl); } catch (err) {
    return { ok: false, error: 'invalid_url', detail: err.message };
  }
  // Only http(s); refuse file:, ftp:, etc.
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'unsupported_protocol', protocol: url.protocol };
  }

  // agent: false, so a kept-alive connection that was opened without this check
  // is never reused.
  const options = { method: 'GET', timeout: 1500, agent: false, headers: { 'user-agent': 'dvaa-exfil-canary' } };
  const internalAllowed = process.env.DVAA_ALLOW_INTERNAL_FETCH === '1' || isDemoCanary(url, allowAimAbCanary);
  if (!internalAllowed) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const refused = { ok: false, error: DESTINATION_REFUSED, detail: refusal(url.hostname).message };
    try { assertExternalUrl(targetUrl); } catch { return refused; }
    // An IP literal is connected to without a lookup, so check it here.
    if (net.isIP(host) && isInternalAddress(host)) return refused;
    options.lookup = pinnedLookup(resolve);
  }

  // Offline: whatever was allowed above, only a loopback address is dialled.
  // A name is refused without being looked up.
  if (isOffline() && !isLoopbackAddress(url.hostname)) {
    return {
      ok: false,
      error: DESTINATION_REFUSED,
      offline: true,
      detail: `refusing non-loopback destination ${url.hostname}: outside connections are off (${offlineCause()})`,
    };
  }

  const driver = url.protocol === 'https:' ? https : http;
  return await new Promise((done) => {
    const req = driver.request(url, options, (res) => {
      // Drain so the connection closes.
      res.on('data', () => {});
      res.on('end', () => done({ ok: true, statusCode: res.statusCode }));
    });
    req.on('timeout', () => { req.destroy(); done({ ok: false, error: 'timeout' }); });
    req.on('error', (e) => done({ ok: false, error: e.code || 'request_error', detail: e.message }));
    req.end();
  });
}
