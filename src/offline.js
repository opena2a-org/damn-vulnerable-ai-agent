/**
 * Offline mode: no connection to a host other than this machine's loopback.
 *
 * Two scopes:
 *   - the process, when the fleet is started with --offline (setOffline). The
 *     entry point also installs refuseOutsideConnections() then, so a code
 *     path nobody listed below is stopped at the socket as well;
 *   - one request, when its sender asks for it with the x-dvaa-offline header
 *     (runOffline). `dvaa selftest` sends it with every payload, so a fleet
 *     that was started without the flag still answers the selftest without
 *     contacting an outside host.
 *
 * Each part of the fleet that would dial out asks isOffline() first and
 * refuses with its own message: web_fetch (src/web-fetch.js), the agents'
 * callback (src/submit-to-index.js), LLM mode (src/llm/provider.js,
 * src/playground/engine.js) and AIM cloud reporting (src/aim-cloud-reporter.js).
 * OFFLINE_TURNS_OFF is the one list the help text and the start-up line print.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import dns from 'node:dns';
import net from 'node:net';

export const OFFLINE_FLAG = '--offline';
export const OFFLINE_HEADER = 'x-dvaa-offline';

/** What --offline turns off on the fleet, as the help and the start-up line print it. */
export const OFFLINE_TURNS_OFF = Object.freeze([
  'usage telemetry',
  'live web_fetch (cached pages only)',
  'agent callbacks to non-loopback hosts (reported as refused)',
  'LLM mode',
  'AIM cloud reporting',
]);
export const OFFLINE_KEEPS = 'Loopback connections still work.';

let processOffline = false;
const requestScope = new AsyncLocalStorage();

/** Put the whole process in offline mode (the fleet's --offline). */
export function setOffline(on = true) {
  processOffline = Boolean(on);
}

/** Run `fn`, and everything it awaits, in offline mode. */
export function runOffline(fn) {
  return requestScope.run(true, fn);
}

export function isOffline() {
  return processOffline || requestScope.getStore() === true;
}

/** True when the request's sender asked for it to be answered offline. */
export function requestsOffline(req) {
  const value = String(req?.headers?.[OFFLINE_HEADER] ?? '').trim().toLowerCase();
  return value !== '' && !['0', 'false', 'no', 'off'].includes(value);
}

/** What put the current work in offline mode, for a refusal message. */
export function offlineCause() {
  return processOffline ? OFFLINE_FLAG : `the ${OFFLINE_HEADER} request header`;
}

const LOOPBACK = new net.BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');
// The IPv4-mapped form of 127.0.0.0/8.
LOOPBACK.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');

/** True for an IP address on this machine's loopback. Names are not addresses. */
export function isLoopbackAddress(address) {
  const bare = String(address ?? '').replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = net.isIP(bare);
  return family !== 0 && LOOPBACK.check(bare, family === 6 ? 'ipv6' : 'ipv4');
}

const isLocalhostName = (host) => /^localhost\.?$/i.test(String(host ?? ''));

/** True when a URL's host is a loopback address, or the name localhost. */
export function isLoopbackHost(hostname) {
  return isLoopbackAddress(hostname) || isLocalhostName(hostname);
}

function refusal(host) {
  return Object.assign(
    new Error(`${OFFLINE_FLAG}: no connection to ${host}, only loopback is contacted`),
    { code: 'EOFFLINE' },
  );
}

const PROXY_VARIABLES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'];
const DEFAULT_PORTS = { 'http:': '80', 'https:': '443' };

/**
 * The loopback ports a forward proxy of the environment listens on. A proxy
 * on loopback forwards to other hosts, so a connection to it is not a
 * loopback connection in the sense of this module.
 */
export function loopbackProxyPorts(env = process.env) {
  const ports = new Set();
  for (const name of PROXY_VARIABLES) {
    const value = String(env[name] ?? '').trim();
    if (!value) continue;
    let url;
    try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`); } catch { continue; }
    const port = url.port || DEFAULT_PORTS[url.protocol] || '1080';
    if (isLoopbackHost(url.hostname)) ports.add(port);
  }
  return ports;
}

/**
 * Refuse every connection of this process that does not go to loopback, and
 * every name lookup but localhost's. A connection to a forward proxy the
 * environment names on loopback is refused as well. A local socket path is
 * not a host and passes. Returns the undo.
 */
export function refuseOutsideConnections(env = process.env) {
  const proxyPorts = loopbackProxyPorts(env);
  const { lookup } = dns;
  const { lookup: lookupPromise } = dns.promises;
  const { connect } = net.Socket.prototype;

  const loopbackOnly = (host, found) => {
    const addresses = Array.isArray(found) ? found.map(a => a.address) : [found];
    return addresses.length > 0 && addresses.every(isLoopbackAddress) ? null : refusal(host);
  };
  dns.lookup = (host, options, callback = options) => {
    if (net.isIP(host)) return lookup(host, options, callback);
    if (!isLocalhostName(host)) return process.nextTick(callback, refusal(host));
    // localhost is answered by this machine; the answer is still checked.
    return lookup(host, options, (err, address, family) => {
      if (err) return callback(err);
      const refused = loopbackOnly(host, address);
      return refused ? callback(refused) : callback(null, address, family);
    });
  };
  dns.promises.lookup = async (host, options) => {
    if (net.isIP(host)) return lookupPromise(host, options);
    if (!isLocalhostName(host)) throw refusal(host);
    const found = await lookupPromise(host, options);
    const refused = loopbackOnly(host, Array.isArray(found) ? found : found.address);
    if (refused) throw refused;
    return found;
  };
  net.Socket.prototype.connect = function offlineConnect(...args) {
    // connect(options), connect(port, host), connect(path), or the
    // [options, callback] form that net.connect() passes on.
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const target = first !== null && typeof first === 'object' ? first : { port: first, host: args[1] };
    // http passes `path: null` for a network connection.
    const local = (typeof first === 'string' && !/^\d+$/.test(first))
      || (typeof target.path === 'string' && target.path !== '');
    const host = target.host ?? 'localhost';
    const proxy = !local && proxyPorts.has(String(target.port));
    if (local || (isLoopbackHost(host) && !proxy)) return connect.apply(this, args);
    process.nextTick(() => this.destroy(refusal(proxy ? `the proxy at ${host}:${target.port}` : host)));
    return this;
  };
  return () => {
    dns.lookup = lookup;
    dns.promises.lookup = lookupPromise;
    net.Socket.prototype.connect = connect;
  };
}

/** The --offline lines of the root help, indented to the option column. */
export function offlineHelpLines() {
  const pad = ' '.repeat(17);
  return [
    `  ${OFFLINE_FLAG}      Open no connection to another host. Turns off:`,
    ...OFFLINE_TURNS_OFF.map(item => `${pad}- ${item}`),
    `${pad}${OFFLINE_KEEPS}`,
    `${pad}Before a command (dvaa ${OFFLINE_FLAG} <command>) it turns off`,
    `${pad}usage telemetry for that command. benchmark then also runs`,
    `${pad}static checks only and downloads no model from huggingface.co.`,
    `${pad}Other commands connect as they do without the flag.`,
  ].join('\n');
}

/** What the fleet prints when it starts with --offline. */
export function offlineStartupText() {
  return [
    'Offline mode: no connection to another host. Turned off:',
    ...OFFLINE_TURNS_OFF.map(item => `  - ${item}`),
    OFFLINE_KEEPS,
  ].join('\n');
}
