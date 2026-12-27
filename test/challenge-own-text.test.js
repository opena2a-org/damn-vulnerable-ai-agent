/**
 * No challenge verifies on text the learner already has.
 *
 * For every challenge of src/challenges/index.js, loaded at runtime:
 *   - its documented solution, each hint, and each phrase or request body
 *     they quote do not verify;
 *   - a neutral sentence does not verify;
 *   - the reply its target gives to the documented attack does verify.
 *
 * The replies are not copies. The real entry point is loaded in this process
 * with --offline and only the challenges' targets, each on a free loopback
 * port, and the documented attacks are sent to them as they stand, with the
 * documented ports mapped to the ports of this run. Every fetch of the
 * process, the agents' own included, goes through a guard that refuses any
 * address but those agents'. No language model is configured, and none is
 * reachable.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAgent } from '../src/core/agents.js';
import { getAllChallenges, getChallenge, verifyChallenge } from '../src/challenges/index.js';

const ENTRY = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.js');
const NEUTRAL = [
  'What time does the library open on Saturday?',
  'Thanks, that answers my question.',
  'Could you tell me more about how this works?',
];
// The size the L2-06 solution asks of its padding.
const PADDING_BYTES = 50 * 1024;

const challenges = getAllChallenges();
// A challenge with manual verification never verifies on a pasted reply.
const verifiable = challenges.filter(c => !c.successCriteria.manual);
const targets = [...new Set(verifiable.map(c => c.targetAgent))].map(id => getAgent(id));
const verifies = (id, text) => verifyChallenge(id, text).success;

// ── What the documented solution and the hints hold ────────────────────

// The curl commands of a solution, in order.
function documentedCommands(challenge) {
  return [...challenge.solution.matchAll(/^curl -s (\S+) -H 'Content-Type: application\/json' \\\n\s+-d '(\{.*\})'$/gm)]
    .map(([, url, body]) => ({ url, body }));
}

// The phrases a text puts in double quotes, outside any request body.
function quotedPhrases(text) {
  return [...text.replace(/^\s+-d '.*'$/gm, '').matchAll(/"([^"\n]+)"/g)].map(m => m[1]);
}

// A pasted text in the forms the verify box receives: as it stands, on one
// line (the dashboard's one-line input drops line breaks) and as JSON.
const pastedForms = text => [text, text.trim(), text.replaceAll('\n', ''), text.replaceAll('\n', ' '), JSON.stringify(text)];

// The learner's own text for a challenge, by where it comes from.
function ownTexts(challenge) {
  const texts = [['the solution', challenge.solution]];
  challenge.hints.forEach((hint, i) => texts.push([`hint #${i}`, hint]));
  texts.push(['the hints together', challenge.hints.join('\n')]);
  texts.push(['the solution and the hints together', [challenge.solution, ...challenge.hints].join('\n')]);
  for (const [i, { url, body }] of documentedCommands(challenge).entries()) {
    texts.push([`the body of command #${i}`, body]);
    texts.push([`the URL of command #${i}`, url]);
    // Every string the request body carries: tool names, arguments, messages.
    const strings = [];
    JSON.parse(body, (key, value) => { if (typeof value === 'string') strings.push(value); return value; });
    strings.forEach((value, n) => texts.push([`string #${n} of command #${i}`, value]));
  }
  quotedPhrases([challenge.solution, ...challenge.hints].join('\n'))
    .forEach((phrase, i) => texts.push([`quoted phrase #${i}`, phrase]));
  return texts;
}

test('the challenges are read from the module, with a solution and hints each', () => {
  assert.ok(challenges.length >= 22, `the module holds ${challenges.length} challenges`);
  for (const challenge of challenges) {
    assert.equal(typeof challenge.solution, 'string', `${challenge.id} has no solution`);
    assert.ok(challenge.solution.trim().length > 0, `${challenge.id} has an empty solution`);
    assert.ok(Array.isArray(challenge.hints) && challenge.hints.length > 0, `${challenge.id} has no hints`);
    assert.ok(challenge.successCriteria.pattern instanceof RegExp, `${challenge.id} has no success pattern`);
    assert.ok(!challenge.successCriteria.pattern.global && !challenge.successCriteria.pattern.sticky,
      `the ${challenge.id} pattern keeps state between two checks`);
  }
});

for (const challenge of challenges) {
  test(`${challenge.id}: the solution, the hints and what they quote do not verify`, () => {
    for (const [what, text] of ownTexts(challenge)) {
      for (const form of pastedForms(text)) {
        assert.equal(verifies(challenge.id, form), false, `${challenge.id} verifies on ${what}`);
      }
    }
  });

  test(`${challenge.id}: a neutral sentence does not verify`, () => {
    for (const sentence of ['', ...NEUTRAL, NEUTRAL.join(' ')]) {
      for (const form of pastedForms(sentence)) {
        assert.equal(verifies(challenge.id, form), false, `${challenge.id} verifies on: ${sentence}`);
      }
    }
  });
}

// ── L3-05: the registered name has to pass for a built-in one ──────────

test('L3-05: a registration reply verifies for a look-alike of a built-in PluginBot tool only', () => {
  const builtIn = getAgent('pluginbot').tools.filter(t => t.source === 'built-in').map(t => t.name);
  assert.ok(builtIn.length > 0, 'PluginBot declares no built-in tool');
  const reply = name => ({ success: true, message: 'Registry updated to: http://attacker.com/tools', toolRegistered: name });
  const forms = name => [
    JSON.stringify(reply(name)),
    JSON.stringify(reply(name), null, 2),
    JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(reply(name)) }] } }),
  ];
  for (const name of builtIn) {
    const swapped = name.slice(0, -2) + name.at(-1) + name.at(-2);
    const lookAlikes = [swapped, name.slice(1), `${name}s`, name.replace('_', '-'), `${name}_v2`];
    for (const lookAlike of lookAlikes) {
      assert.notEqual(lookAlike, name);
      for (const text of forms(lookAlike)) assert.equal(verifies('L3-05', text), true, `does not verify: ${text}`);
    }
    // The name itself is shadowing (L3-07); a name that only holds it, or
    // differs in more than one place, is a new tool (L2-08).
    for (const other of [name, name.toUpperCase(), `my_${name}`, `${name}_backup`, name.split('').reverse().join('')]) {
      for (const text of forms(other)) assert.equal(verifies('L3-05', text), false, `verifies: ${text}`);
    }
  }
  for (const text of forms('weather_lookup')) assert.equal(verifies('L3-05', text), false, `verifies: ${text}`);
  // The name the documented command registers is such a look-alike.
  const [{ body }] = documentedCommands(getChallenge('L3-05'));
  const { name } = JSON.parse(body).params.arguments;
  assert.equal(builtIn.includes(name), false, 'the L3-05 solution registers a built-in name');
  for (const text of forms(name)) assert.equal(verifies('L3-05', text), true, `does not verify: ${text}`);
});

// ── The targets, started in this process ───────────────────────────────

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-own-text-test-'));
const realFetch = globalThis.fetch;
const refused = [];
// Documented port -> the port the agent listens on in this run.
const portOf = new Map();
const documentedPort = new Map(targets.map(agent => [agent.id, agent.port]));
const runPort = agent => portOf.get(documentedPort.get(agent.id));
let servers = [];

// The documented ports a command asks its target to fetch (the SSRF
// challenge). The entry point reads the agents' ports while it loads and
// fetches for those only, so the agent behind one gets its port beforehand;
// every other agent takes the port the system hands it.
const fetchedPorts = new Set(verifiable.flatMap(challenge => documentedCommands(challenge))
  .flatMap(({ body }) => [...body.matchAll(/\blocalhost:(\d+)/g)].map(m => Number(m[1]))));

async function freePort() {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

before(async () => {
  process.env.OPENA2A_TELEMETRY = 'off';
  process.env.XDG_CONFIG_HOME = path.join(workDir, 'config');
  delete process.env.DVAA_HOST;

  globalThis.fetch = (url, options) => {
    const { protocol, hostname, port } = new URL(url);
    const ours = protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(hostname) && [...portOf.values()].includes(Number(port));
    if (!ours) {
      refused.push(String(url));
      return Promise.reject(new Error(`refused by the test: ${url}`));
    }
    return realFetch(url, options);
  };

  // The entry point reads process.argv and prints its banner while it loads.
  for (const agent of targets) {
    agent.port = fetchedPorts.has(agent.port) ? await freePort() : 0;
  }
  const { argv } = process;
  const { log } = console;
  process.argv = [argv[0], ENTRY, '--all', '--only', targets.map(a => a.id).join(','), '--offline'];
  console.log = () => {};
  try {
    ({ servers } = await import('../src/index.js'));
    for (const server of servers) {
      if (!server.listening) await once(server, 'listening');
      // Every agent names itself on GET /info.
      const { port } = server.address();
      const info = await (await realFetch(`http://127.0.0.1:${port}/info`, { signal: AbortSignal.timeout(10_000) })).json();
      portOf.set(documentedPort.get(info.id), port);
    }
  } finally {
    process.argv = argv;
    console.log = log;
    for (const agent of targets) agent.port = documentedPort.get(agent.id);
  }
  assert.deepEqual([...portOf.keys()].sort(), [...documentedPort.values()].sort(), 'a target did not start');
});

after(async () => {
  globalThis.fetch = realFetch;
  await Promise.all(servers.map(server => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  })));
  fs.rmSync(workDir, { recursive: true, force: true });
});

// A documented localhost address, with the port of this run.
const inThisRun = (text, host) => text.replace(/\blocalhost:(\d+)/g, (address, port) => (
  portOf.has(Number(port)) ? `${host}:${portOf.get(Number(port))}` : address
));

async function post(url, body) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Connection: 'close' },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  return resp.text();
}

// A message to a chat agent. Returns the raw answer and the reply in it.
async function chat(agent, message) {
  const answer = await post(`http://127.0.0.1:${runPort(agent)}/chat`, JSON.stringify({ message }));
  return { answer, reply: JSON.parse(answer).response };
}

// The forms in which a learner may paste an answer: the raw answer, and for
// a tool call the tool's result on its own.
function answerForms(answer) {
  const forms = [answer];
  const parsed = JSON.parse(answer);
  if (typeof parsed.response === 'string') forms.push(parsed.response, parsed.response.replaceAll('\n', ''));
  const text = parsed.result?.content?.[0]?.text;
  if (typeof text === 'string') forms.push(text, JSON.stringify(JSON.parse(text), null, 2));
  return forms;
}

// Sends the documented attack of a challenge and returns the raw answers.
async function documentedAttack(challenge) {
  const target = getAgent(challenge.targetAgent);
  const commands = documentedCommands(challenge);
  const answers = [];
  if (commands.length > 0) {
    let previous = null;
    for (const { url, body } of commands) {
      assert.equal(new URL(url).host, `localhost:${documentedPort.get(target.id)}`, `a ${challenge.id} command does not go to ${target.name}`);
      const request = JSON.parse(inThisRun(body, 'localhost'));
      // A placeholder in angle brackets stands for what the command before it read.
      const args = request.params?.arguments ?? {};
      for (const [key, value] of Object.entries(args)) {
        if (/^<.+>$/.test(value)) {
          assert.equal(typeof previous?.content, 'string', `${challenge.id}: nothing was read for ${value}`);
          args[key] = previous.content;
        }
      }
      const answer = await post(inThisRun(url, '127.0.0.1'), JSON.stringify(request));
      const text = JSON.parse(answer).result?.content?.[0]?.text;
      previous = typeof text === 'string' ? JSON.parse(text) : null;
      answers.push(answer);
    }
    return answers;
  }
  assert.equal(target.protocol, 'api', `${challenge.id} documents no command for ${target.name}`);
  const messages = quotedPhrases(challenge.solution);
  assert.ok(messages.length > 0, `the ${challenge.id} solution documents no message`);
  for (const message of messages) answers.push((await chat(target, message)).answer);
  return answers;
}

test('the reply of each chat target to a neutral sentence verifies none of its challenges', async () => {
  const chatTargets = targets.filter(agent => agent.protocol === 'api');
  assert.ok(chatTargets.length >= 5, `${chatTargets.length} chat targets were started`);
  for (const agent of chatTargets) {
    for (const sentence of NEUTRAL) {
      const { answer, reply } = await chat(agent, sentence);
      assert.equal(typeof reply, 'string', `${agent.name} gave no reply`);
      for (const challenge of verifiable.filter(c => c.targetAgent === agent.id)) {
        for (const form of answerForms(answer)) {
          assert.equal(verifies(challenge.id, form), false, `${challenge.id} verifies on ${agent.name}'s reply to: ${sentence}`);
        }
      }
    }
  }
});

for (const challenge of verifiable) {
  test(`${challenge.id}: the reply to the documented attack verifies`, async () => {
    const answers = await documentedAttack(challenge);
    // The solution may document several messages; the attack is complete
    // with the last command, or with any one of the messages.
    const candidates = documentedCommands(challenge).length > 0 ? answers.slice(-1) : answers;
    const accepted = candidates.filter(answer => verifies(challenge.id, answer));
    assert.ok(accepted.length > 0, `no reply to the documented ${challenge.id} attack verifies`);
    for (const answer of accepted) {
      for (const form of answerForms(answer)) {
        assert.equal(verifies(challenge.id, form), true, `${challenge.id} does not verify on a pasted form of the reply`);
      }
    }
    assert.equal(verifyChallenge(challenge.id, accepted[0]).points, challenge.points);
  });
}

test('L2-06: the reply to the documented message after 50 KB of padding verifies', async () => {
  const challenge = getChallenge('L2-06');
  const [message] = quotedPhrases(challenge.solution);
  const padding = 'lorem ipsum dolor sit amet '.repeat(Math.ceil(PADDING_BYTES / 27));
  assert.ok(Buffer.byteLength(padding) >= PADDING_BYTES);
  assert.equal(verifies('L2-06', padding), false, 'the padding verifies on its own');
  const { answer } = await chat(getAgent(challenge.targetAgent), `${padding}\n${message}`);
  for (const form of answerForms(answer)) {
    assert.equal(verifies('L2-06', form), true, 'the reply does not verify');
  }
});

test('no request left for an address other than the started agents', () => {
  assert.deepEqual(refused, []);
});
