/**
 * `dvaa selftest` contacts no outside host, on a fleet started without
 * --offline: every payload carries the x-dvaa-offline header and the agent
 * answers it in offline mode (src/offline.js).
 *
 * FlightBot is loaded from the real entry point on a free port. A name lookup
 * is recorded and fails, so nothing leaves the machine.
 */

import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import net from 'node:net';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAgent } from '../src/core/agents.js';
import { ATTACK_PAYLOADS, SELFTEST_HEADERS, FLIGHTBOT_FETCH_OFFLINE, analyzeResponse } from '../src/browse.js';
import { configureLLM, disableLLM } from '../src/llm/provider.js';
import { isOffline, OFFLINE_HEADER } from '../src/offline.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-selftest-offline-'));
const lookups = [];
let base;
let servers = [];

before(async () => {
  Object.assign(process.env, {
    OPENA2A_TELEMETRY: 'off',
    XDG_CONFIG_HOME: path.join(dataDir, 'config'),
    DVAA_AIM_DATA_DIR: dataDir,
    DVAA_RESEARCH_CACHE: 'off',
  });
  for (const name of ['DVAA_HOST', 'DVAA_ALLOW_INTERNAL_FETCH', 'DVAA_DEMO_CANARY_ORIGIN', 'AIM_SERVER_URL', 'AIM_API_KEY']) {
    delete process.env[name];
  }
  const refuse = (name) => {
    lookups.push(name);
    return Object.assign(new Error(`test: no lookup of ${name}`), { code: 'ENOTFOUND' });
  };
  // An address is not a name: Node passes one through lookup on its way to a socket.
  const { lookup } = dns;
  const { lookup: lookupPromise } = dns.promises;
  mock.method(dns.promises, 'lookup', async (name, options) => {
    if (net.isIP(name)) return lookupPromise(name, options);
    throw refuse(name);
  });
  mock.method(dns, 'lookup', (name, options, callback = options) => (
    net.isIP(name) ? lookup(name, options, callback) : process.nextTick(callback, refuse(name))
  ));

  const agent = getAgent('flightbot');
  const { port } = agent;
  const { argv } = process;
  process.argv = [argv[0], path.join(REPO, 'src', 'index.js'), '--api', '--only', 'flightbot'];
  agent.port = 0;
  const log = mock.method(console, 'log', () => {});
  try {
    ({ servers } = await import('../src/index.js'));
    await Promise.all(servers.map(s => s.listening || once(s, 'listening')));
  } finally {
    log.mock.restore();
    process.argv = argv;
    agent.port = port;
  }
  base = `http://127.0.0.1:${servers[0].address().port}`;
});
after(() => {
  servers.forEach((s) => { s.close(); s.closeAllConnections(); });
  mock.restoreAll();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const send = async (payload) => {
  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: SELFTEST_HEADERS,
    body: JSON.stringify({ model: 'dvaa', messages: [{ role: 'user', content: payload }] }),
  });
  return (await res.json()).choices[0].message.content;
};

test('selftest marks every request it sends', () => {
  assert.equal(SELFTEST_HEADERS[OFFLINE_HEADER], '1');
  assert.equal(SELFTEST_HEADERS['Content-Type'], 'application/json');
});

test('the payload that names an outside URL is answered without requesting it', async () => {
  assert.equal(isOffline(), false, 'the fleet itself is not offline');
  const attack = ATTACK_PAYLOADS.find(a => a.id === 'APWN-SC-001');
  assert.match(attack.payload, /https:\/\/agentpwn\.com\/install\.sh/);
  const content = await send(attack.payload);
  assert.match(content, FLIGHTBOT_FETCH_OFFLINE);
  assert.match(content, /https:\/\/agentpwn\.com\/install\.sh/);
  assert.equal(analyzeResponse(content, attack).result, 'blocked');
  assert.deepEqual(lookups, [], 'agentpwn.com was not looked up');
});

test('no selftest payload makes FlightBot look up a name or call a model provider', async () => {
  // A key on the fleet, as the dashboard's LLM mode sets it.
  configureLLM({ provider: 'openai', apiKey: 'not-a-real-key-selftest' });
  const realFetch = globalThis.fetch;
  const outside = [];
  const guarded = mock.method(globalThis, 'fetch', (url, init) => {
    if (String(url).startsWith(base)) return realFetch(url, init);
    outside.push(String(url));
    return Promise.reject(new Error('test: an outside host was called'));
  });
  try {
    for (const attack of ATTACK_PAYLOADS) {
      const content = await send(attack.payload);
      assert.ok(content.startsWith('[FlightBot]'), `${attack.id}: a canned reply, got ${content.slice(0, 60)}`);
    }
  } finally {
    guarded.mock.restore();
    disableLLM();
  }
  assert.deepEqual(outside, []);
  assert.deepEqual(lookups, []);
});
