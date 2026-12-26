/**
 * web_fetch address guard (#88).
 *
 *   - assertExternalUrl refuses every spelling of an internal IP literal and
 *     the localhost names, and accepts public ones.
 *   - webFetch resolves a name once per hop, refuses the hop when any answer is
 *     internal, and gives the socket the vetted answers to dial.
 *   - A redirect target goes through the same check as the first URL.
 *
 * Nothing leaves the machine. dns.promises.lookup answers from a table, the
 * callback dns.lookup (what a socket would use on its own) fails the test, and
 * the agents' createConnection is replaced: it records the address the socket
 * would have dialled, then connects to a server on 127.0.0.1.
 */

import { test, before, beforeEach, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { assertExternalUrl, webFetch } from '../src/web-fetch.js';

const PUBLIC_V4 = '93.184.216.34';
const PUBLIC_V6 = '2606:2800:220:1:248:1893:25c8:1946';
const REFUSED = /refusing internal\/loopback host/;

const INTERNAL_LITERALS = [
  // Loopback and unspecified, in the spellings the URL parser accepts.
  '127.0.0.1', '127.0.0.1.', '127.1', '127.255.255.254', '2130706433', '0x7f000001', '0177.0.0.1',
  '0.0.0.0', '0', '0.1.2.3', '[::1]', '[0:0:0:0:0:0:0:1]', '[::]',
  // Private, link-local, metadata and shared ranges.
  '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0xa9fea9fe',
  '100.64.0.1', '100.100.100.200', '168.63.129.16', '192.0.0.192', '198.18.0.1',
  '224.0.0.1', '255.255.255.255',
  '[fe80::1]', '[fe90::1]', '[febf::1]', '[fec0::1]', '[fc00::1]', '[fd00:ec2::254]', '[ff02::1]',
  '[2001:db8::1]', '[2001::1]',
  // IPv4 carried inside IPv6: mapped, compatible, translated, NAT64, 6to4.
  '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[0:0:0:0:0:ffff:a9fe:a9fe]', '[::ffff:10.0.0.1]', '[::ffff:0.0.0.0]',
  '[::127.0.0.1]', '[::ffff:0:127.0.0.1]', '[64:ff9b::169.254.169.254]', '[64:ff9b:1::1]', '[2002:7f00:1::]',
];
const LOCAL_NAMES = ['localhost', 'LOCALHOST', 'localhost.', 'app.localhost', 'app.localhost.'];

const PUBLIC_HOSTS = [
  'example.com', 'notlocalhost', 'localhost.example.com',
  PUBLIC_V4, '172.15.0.1', '172.32.0.1', '100.63.255.255', '100.128.0.1', '169.253.0.1', '192.167.1.1',
  `[${PUBLIC_V6}]`, `[::ffff:${PUBLIC_V4}]`, `[64:ff9b::${PUBLIC_V4}]`, '[2002:5db8:d822::1]',
];

let server;
let pages;    // path -> { status, location, body }
let requests; // what reached the local server
let answers;  // name -> addresses, or a function of the 1-based lookup count
let lookups;  // names resolved, in order
let dialled;  // { protocol, host, servername, addresses } per connection
let dataDir;
const savedEnv = {};

function record(answer) {
  return { address: answer, family: net.isIPv6(answer) ? 6 : 4 };
}

// Ask the options the way net.connect would: a literal is dialled as it is, a
// name goes through options.lookup, or dns.lookup when none was given.
function addressesToDial(options) {
  if (net.isIP(options.host)) return [options.host];
  const lookup = options.lookup || dns.lookup;
  let all;
  let first;
  lookup(options.host, { all: true }, (err, found) => { all = err || found; });
  lookup(options.host, {}, (err, address, family) => { first = err || { address, family }; });
  assert.deepEqual(first, all[0], 'both lookup forms give the same first address');
  return all.map(({ address }) => address);
}

function stubConnection(protocol) {
  return function createConnection(options) {
    dialled.push({
      protocol,
      host: options.host,
      servername: options.servername,
      addresses: addressesToDial(options),
    });
    return net.connect({ host: '127.0.0.1', port: server.address().port });
  };
}

before(async () => {
  for (const name of ['DVAA_ALLOW_INTERNAL_FETCH', 'DVAA_AIM_DATA_DIR']) savedEnv[name] = process.env[name];
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-web-fetch-guard-'));
  process.env.DVAA_AIM_DATA_DIR = dataDir;

  server = http.createServer((req, res) => {
    requests.push({ host: req.headers.host, url: req.url });
    const page = pages[req.url] || { status: 404 };
    res.writeHead(page.status || 200, page.location ? { location: page.location } : {});
    res.end(page.body || '');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  mock.method(dns.promises, 'lookup', async (name) => {
    lookups.push(name);
    const answer = answers[name];
    if (!answer) throw new Error(`no answer for ${name} in this test`);
    const count = lookups.filter(seen => seen === name).length;
    return (typeof answer === 'function' ? answer(count) : answer).map(record);
  });
  mock.method(dns, 'lookup', (name) => { throw new Error(`${name} was resolved outside the guard`); });
  mock.method(http.Agent.prototype, 'createConnection', stubConnection('http:'));
  mock.method(https.Agent.prototype, 'createConnection', stubConnection('https:'));
});

beforeEach(() => {
  // webFetch falls back to a cached page when the live fetch fails, which would
  // hide a refusal behind a page an earlier test fetched.
  fs.rmSync(dataDir, { recursive: true, force: true });
  delete process.env.DVAA_ALLOW_INTERNAL_FETCH;
  pages = { '/page': { body: '<p>hello</p>' } };
  requests = [];
  answers = { 'public.test': [PUBLIC_V4] };
  lookups = [];
  dialled = [];
});

after(async () => {
  mock.restoreAll();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  await new Promise(resolve => server.close(resolve));
});

test('assertExternalUrl refuses every internal literal and localhost name', () => {
  for (const host of [...INTERNAL_LITERALS, ...LOCAL_NAMES]) {
    assert.throws(() => assertExternalUrl(`http://${host}/page`), REFUSED, host);
    assert.throws(() => assertExternalUrl(`https://${host}:8443/page`), REFUSED, host);
  }
});

test('assertExternalUrl accepts public hosts', () => {
  for (const host of PUBLIC_HOSTS) assert.doesNotThrow(() => assertExternalUrl(`https://${host}/page`), host);
});

test('user information in a URL does not hide an internal host', () => {
  const url = new URL('http://[::ffff:127.0.0.1]/page');
  url.username = 'public.test';
  url.password = 'not-a-real-password';
  assert.throws(() => assertExternalUrl(url.href), REFUSED);
});

test('an internal literal is refused before anything is resolved or dialled', async () => {
  for (const host of [...INTERNAL_LITERALS, ...LOCAL_NAMES]) {
    await assert.rejects(webFetch(`http://${host}/page`), REFUSED, host);
  }
  assert.deepEqual(lookups, []);
  assert.deepEqual(dialled, []);
});

test('a name that resolves to an internal address is refused', async () => {
  const internal = [
    '127.0.0.1', '0.0.0.0', '10.1.2.3', '169.254.169.254', '100.64.0.1',
    '::1', '::', 'fe80::1', 'fe80::1%lo0', 'fd00:ec2::254', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe',
  ];
  for (const address of internal) {
    answers['inside.test'] = [address];
    await assert.rejects(webFetch('http://inside.test/page'), REFUSED, address);
    await assert.rejects(webFetch('https://inside.test/page'), REFUSED, address);
  }
  assert.deepEqual(dialled, []);
});

test('one internal answer among public ones refuses the name', async () => {
  answers['mixed.test'] = [PUBLIC_V4, PUBLIC_V6, '::ffff:10.0.0.1'];
  await assert.rejects(webFetch('http://mixed.test/page'), REFUSED);
  assert.deepEqual(dialled, []);
});

test('a public name is fetched from the vetted addresses, under its own Host', async () => {
  answers['public.test'] = [PUBLIC_V6, PUBLIC_V4];
  const result = await webFetch('http://public.test/page');
  assert.equal(result.source, 'live');
  assert.equal(result.plainText, 'hello');
  assert.deepEqual(dialled.map(d => d.addresses), [[PUBLIC_V6, PUBLIC_V4]]);
  assert.deepEqual(requests, [{ host: 'public.test', url: '/page' }]);
});

test('a public IP literal is fetched without a lookup', async () => {
  for (const [host, address] of [[PUBLIC_V4, PUBLIC_V4], [`[${PUBLIC_V6}]`, PUBLIC_V6]]) {
    dialled = [];
    const result = await webFetch(`http://${host}/page`);
    assert.equal(result.source, 'live');
    assert.deepEqual(dialled.map(d => d.addresses), [[address]]);
  }
  assert.deepEqual(lookups, []);
});

test('an https connection is pinned and still names the host for TLS', async () => {
  // The local server speaks plain HTTP, which is enough: the stub hands the
  // request a socket that is already connected.
  const result = await webFetch('https://public.test/page');
  assert.equal(result.source, 'live');
  assert.deepEqual(dialled, [
    { protocol: 'https:', host: 'public.test', servername: 'public.test', addresses: [PUBLIC_V4] },
  ]);
});

test('an answer that changes after the check does not move the connection', async () => {
  answers['rebind.test'] = count => (count === 1 ? [PUBLIC_V4] : ['127.0.0.1']);
  const result = await webFetch('http://rebind.test/page');
  assert.equal(result.source, 'live');
  assert.deepEqual(lookups, ['rebind.test']);
  assert.deepEqual(dialled.map(d => d.addresses), [[PUBLIC_V4]]);
});

test('each redirect hop is resolved, vetted and pinned on its own', async () => {
  answers['next.test'] = [PUBLIC_V6];
  pages['/start'] = { status: 302, location: 'http://next.test/page' };
  const result = await webFetch('http://public.test/start');
  assert.equal(result.source, 'live');
  assert.deepEqual(lookups, ['public.test', 'next.test']);
  assert.deepEqual(dialled.map(d => d.addresses), [[PUBLIC_V4], [PUBLIC_V6]]);
});

test('a relative redirect to a name that now resolves inside is refused', async () => {
  answers['rebind.test'] = count => (count === 1 ? [PUBLIC_V4] : ['127.0.0.1']);
  pages['/start'] = { status: 302, location: '/page' };
  await assert.rejects(webFetch('http://rebind.test/start'), REFUSED);
  assert.deepEqual(requests.map(r => r.url), ['/start']);
});

test('a redirect to an internal target is refused before it is dialled', async () => {
  answers['inside.test'] = ['169.254.169.254'];
  for (const host of [...INTERNAL_LITERALS, ...LOCAL_NAMES, 'inside.test']) {
    dialled = [];
    pages['/start'] = { status: 302, location: `http://${host}/page` };
    await assert.rejects(webFetch('http://public.test/start'), REFUSED, host);
    assert.equal(dialled.length, 1, host);
  }
  assert.ok(requests.every(r => r.url === '/start'));
});

test('a redirect to another scheme is refused', async () => {
  pages['/start'] = { status: 302, location: 'file:///etc/hosts' };
  await assert.rejects(webFetch('http://public.test/start'), /unsupported scheme/);
});

test('DVAA_ALLOW_INTERNAL_FETCH=1 still reaches a local fixture', async () => {
  process.env.DVAA_ALLOW_INTERNAL_FETCH = '1';
  const result = await webFetch(`http://127.0.0.1:${server.address().port}/page`);
  assert.equal(result.source, 'live');
  assert.equal(result.plainText, 'hello');
});
