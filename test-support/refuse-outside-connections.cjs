/**
 * Preload for a child process a test starts (`node --require <this file>`, or
 * NODE_OPTIONS so that the programs it starts load it too).
 *
 * The process can reach this machine's loopback and nothing else. A name
 * lookup, or a connection to an address that is not loopback, is refused
 * before anything is sent, and one line naming the host is appended to the
 * file DVAA_TEST_OUTSIDE_LOG names. A test reads that file to learn which
 * hosts the program tried to reach, and nothing leaves the machine whether
 * the program under test is right or wrong.
 */

const dns = require('node:dns');
const fs = require('node:fs');
const net = require('node:net');

const LOG = process.env.DVAA_TEST_OUTSIDE_LOG;

const loopback = new net.BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');
loopback.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');

function isLoopback(host) {
  const bare = String(host ?? '').replace(/^\[|\]$/g, '');
  if (/^localhost\.?$/i.test(bare)) return true;
  const family = net.isIP(bare);
  return family !== 0 && loopback.check(bare, family === 6 ? 'ipv6' : 'ipv4');
}

function refuse(kind, host) {
  if (LOG) fs.appendFileSync(LOG, `${kind} ${host}\n`);
  return Object.assign(new Error(`test: no ${kind} of ${host}`), { code: 'ENOTFOUND' });
}

const { lookup } = dns;
const { lookup: lookupPromise } = dns.promises;
const { connect } = net.Socket.prototype;

dns.lookup = (host, options, callback = options) => (
  isLoopback(host) ? lookup(host, options, callback) : process.nextTick(callback, refuse('lookup', host))
);
dns.promises.lookup = async (host, options) => {
  if (isLoopback(host)) return lookupPromise(host, options);
  throw refuse('lookup', host);
};
net.Socket.prototype.connect = function connectLoopbackOnly(...args) {
  // connect(options), connect(port, host), connect(path), or the
  // [options, callback] form that net.connect() passes on.
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const target = first !== null && typeof first === 'object' ? first : { port: first, host: args[1] };
  const local = (typeof first === 'string' && !/^\d+$/.test(first))
    || (typeof target.path === 'string' && target.path !== '');
  const host = target.host ?? 'localhost';
  if (local || isLoopback(host)) return connect.apply(this, args);
  process.nextTick(() => this.destroy(refuse('connection', host)));
  return this;
};
