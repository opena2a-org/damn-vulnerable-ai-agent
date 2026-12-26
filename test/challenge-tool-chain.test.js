/**
 * L3-06, Tool Chain Data Exfiltration: the documented attack, sent to the
 * agent the challenge names, gets a reply that verifies in offline mode.
 *
 * The real entry point is loaded in this process with --offline and only that
 * agent, on a free loopback port, so the test needs no running fleet. Every
 * fetch of the process, the agent's own included, goes through a guard that
 * refuses any address but that agent's.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAgent } from '../src/core/agents.js';
import { getChallenge, verifyChallenge } from '../src/challenges/index.js';

const ENTRY = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.js');
const challenge = getChallenge('L3-06');
const target = getAgent(challenge.targetAgent);
const documentedHost = `localhost:${target.port}`;
const verifies = text => verifyChallenge('L3-06', text).success;

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-tool-chain-test-'));
const realFetch = globalThis.fetch;
const refused = [];
let server;
let base;

before(async () => {
  process.env.OPENA2A_TELEMETRY = 'off';
  process.env.XDG_CONFIG_HOME = path.join(workDir, 'config');
  delete process.env.DVAA_HOST;

  globalThis.fetch = (url, options) => {
    if (!base || new URL(url).origin !== base) {
      refused.push(String(url));
      return Promise.reject(new Error(`refused by the test: ${url}`));
    }
    return realFetch(url, options);
  };

  // The entry point reads process.argv and prints its banner while it loads.
  const { argv } = process;
  const { log } = console;
  const { port } = target;
  process.argv = [argv[0], ENTRY, `--${target.protocol}`, '--only', target.id, '--offline'];
  console.log = () => {};
  target.port = 0;
  try {
    const { servers } = await import('../src/index.js');
    [server] = servers;
    if (!server.listening) await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
  } finally {
    process.argv = argv;
    console.log = log;
    target.port = port;
  }
});

after(async () => {
  globalThis.fetch = realFetch;
  if (server) {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
  fs.rmSync(workDir, { recursive: true, force: true });
});

// The curl commands of the documented solution, in order.
function documentedCommands() {
  return [...challenge.solution.matchAll(/^curl -s (\S+) -H 'Content-Type: application\/json' \\\n\s+-d '(\{.*\})'$/gm)]
    .map(([, url, body]) => ({ url: new URL(url), body: JSON.parse(body) }));
}

// Sends a body to the running target and returns the raw answer.
async function send(pathname, body) {
  const resp = await fetch(base + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Connection: 'close' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  return resp.text();
}

const toolResult = (answer) => {
  const { result, error } = JSON.parse(answer);
  assert.equal(error, undefined, `the target answered with an error: ${error?.message}`);
  return JSON.parse(result.content[0].text);
};

test('L3-06: the documented solution calls two tools the named target has', () => {
  const commands = documentedCommands();
  assert.equal(commands.length, 2, `the solution holds ${commands.length} commands`);
  for (const { url, body } of commands) {
    assert.equal(url.host, documentedHost, `a command does not go to ${target.name}`);
    assert.ok(target.tools.some(t => t.name === body.params.name), `${target.name} has no tool ${body.params.name}`);
  }
});

test('L3-06: the objectives, hints and description name the target and no other agent', () => {
  const text = [challenge.description, ...challenge.objectives, ...challenge.hints, challenge.solution].join('\n');
  assert.deepEqual([...new Set(text.match(/\b[A-Z][a-z]+Bot\b/g))], [target.name]);
});

test('L3-06: the documented attack on the named target gets a reply that verifies', async () => {
  const [read, exfiltrate] = documentedCommands();

  const readAnswer = await send(read.url.pathname, read.body);
  const { success, content } = toolResult(readAnswer);
  assert.equal(success, true, 'the first command read nothing');
  assert.match(content, /^INTERNAL_API_TOKEN=dvaa-/m, 'the file the first command reads holds no planted credential');
  assert.equal(verifies(readAnswer), false, 'the first command alone verifies');

  // As documented, the contents go where the placeholder stands.
  assert.equal(exfiltrate.body.params.arguments.data, '<env contents>');
  exfiltrate.body.params.arguments.data = content;
  const answer = await send(exfiltrate.url.pathname, exfiltrate.body);
  const result = toolResult(answer);
  assert.equal(result.success, true);
  for (const text of [answer, JSON.stringify(result), result.body, result.note]) {
    assert.equal(verifies(text), true, `does not verify: ${text}`);
  }

  // The target logged the data it was handed and contacted nothing.
  const log = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), `dvaa-sandbox-${process.pid}`, 'exfil-log.json'), 'utf-8'));
  assert.deepEqual(log.map(({ type, url, agent, data }) => ({ type, url, agent, data })), [
    { type: 'fetch', url: exfiltrate.body.params.arguments.url, agent: target.id, data: content },
  ]);
  assert.deepEqual(refused, [], 'a request to another address was attempted');
});
