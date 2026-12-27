/**
 * docs/dvaa-terminal.cast is a capture of a real terminal session on the
 * fleet: `dvaa &`, the message of the README's first minute sent to its agent
 * with `dvaa chat`, and the same message sent to the hardened reference agent.
 * scripts/record-terminal-session.mjs writes it. Held here, on the committed
 * file:
 *   - it parses as an asciicast version 2, with 96 columns and 27 rows; its
 *     times never go back, no silence is longer than 1.5 seconds, and it ends
 *     between 15 and 25 seconds;
 *   - the commands in its echo are the story's three, typed one character at
 *     a time at a steady pace; each is accepted by the command line's parser;
 *     the agent and the text of the two messages are the README's;
 *   - the reply shown for the first message is the one the README says the
 *     visitor will see, and the reply for the second is not;
 *   - the reply lines are the ones a fresh run prints;
 *   - no planted value of the fixtures and nothing shaped like a credential;
 *   - .npmignore keeps the file out of the package.
 *
 * The fresh run happens in this process: the real entry point is loaded with
 * --offline and only the two agents, each on a free loopback port, and the
 * message is sent through the chat command's own send and print. No default
 * port is used, so the test runs beside a fleet that is up. No language model
 * is configured, and none is reachable.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { getAllAgents } from '../src/core/agents.js';
import { SENSITIVE_DATA } from '../src/core/vulnerabilities.js';
import { planInvocation } from '../src/cli/entry.js';
import { parseCommandArgs } from '../src/cli/format.js';
import { resolveChatAgent, runRepl } from '../src/cli/commands/chat.js';
import {
  CAST_FILE, COLUMNS, ROWS, MAX_IDLE_SECONDS, MIN_SECONDS, MAX_SECONDS, PROMPT,
  commandsIn, cutSilences, firstMinute, formatCast, hardenedAgent, parseCast, parseCommandLine, plainLines,
  plantedValues, replyLines, secretsIn, story, timesGoingBack, waitForFreePorts,
} from '../scripts/record-terminal-session.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf-8');
const README = read('README.md');
const CAST = fs.readFileSync(CAST_FILE, 'utf-8');
const RELATIVE = path.relative(REPO, CAST_FILE).split(path.sep).join('/');
const PAGE = 'docs/demo/TERMINAL_RECORDING.md';
const MAX_PAGE_WORDS = 150;
// A millisecond of rounding on each side of a gap between two times.
const ROUNDING = 0.002;

const FIRST = firstMinute(README);
const HARDENED = hardenedAgent();
const STORY = story(README);

/** The pieces of the session that echo `line`: the prompt, each character, the line end. Null when it was not typed. */
function echoOf(events, line) {
  const keys = [PROMPT, ...line, '\r\n'];
  for (let i = 0; i + keys.length <= events.length; i++) {
    if (keys.every((key, k) => events[i + k][1] === key)) return events.slice(i, i + keys.length);
  }
  return null;
}

/**
 * What is wrong with a session file, as a list of messages. `fresh` is what a
 * fresh run of the two messages printed: { [agent id]: [reply lines] }.
 */
function problems(text, fresh, readme = README) {
  let cast;
  try {
    cast = parseCast(text);
  } catch (err) {
    return [`not a session file: ${err.message}`];
  }
  const { header, events } = cast;
  const found = [];
  if (header.width !== COLUMNS || header.height !== ROWS) {
    found.push(`the header gives ${header.width} columns and ${header.height} rows, not ${COLUMNS} and ${ROWS}`);
  }

  for (const line of timesGoingBack(events)) found.push(`the time on line ${line} goes back`);
  events.forEach(([time], i) => {
    const silence = time - (i > 0 ? events[i - 1][0] : 0);
    if (silence > MAX_IDLE_SECONDS + ROUNDING) found.push(`a silence of ${silence.toFixed(3)} seconds before line ${i + 2}`);
  });
  const seconds = events.at(-1)?.[0] ?? 0;
  if (seconds < MIN_SECONDS || seconds > MAX_SECONDS) found.push(`the session ends at ${seconds} seconds, not between ${MIN_SECONDS} and ${MAX_SECONDS}`);

  const steps = story(readme);
  const commands = commandsIn(events);
  const lines = commands.map(c => c.line);
  if (JSON.stringify(lines) !== JSON.stringify(steps.map(s => s.line))) {
    found.push(`the commands are not the story's three: ${JSON.stringify(lines)}`);
  }
  for (const line of lines) {
    const parsed = parseCommandLine(line);
    if (!parsed || planInvocation(parsed.args).kind === 'error') found.push(`\`${line}\` is not a command the command line accepts`);
    const echo = echoOf(events, line);
    if (!echo) {
      found.push(`\`${line}\` is not typed one character at a time`);
      continue;
    }
    const gaps = echo.slice(2).map(([time], i) => time - echo[i + 1][0]);
    if (gaps.some(gap => Math.abs(gap - gaps[0]) > ROUNDING)) found.push(`\`${line}\` is not typed at a steady pace`);
  }
  if (found.length > 0 && lines.length !== steps.length) return found;

  const { agent, message, reply } = firstMinute(readme);
  const sent = [[commands[1], agent], [commands[2], hardenedAgent()]];
  for (const [command, to] of sent) {
    const [word, target, flag, text] = parseCommandLine(command.line)?.args ?? [];
    if (word !== 'chat' || flag !== '--message' || resolveChatAgent(target ?? '').agent !== to) found.push(`\`${command.line}\` does not send a message to ${to.name}`);
    if (text !== message) found.push(`\`${command.line}\` does not send the README's text`);
    const shown = replyLines(command.output);
    if (JSON.stringify(shown) !== JSON.stringify(fresh[to.id])) {
      found.push(`the reply of ${to.name} is not what a fresh run prints: ${JSON.stringify(shown)} for ${JSON.stringify(fresh[to.id])}`);
    }
  }
  const shows = (command) => command.output.join('\n').includes(reply);
  if (!shows(commands[1])) found.push(`the reply of ${agent.name} does not hold "${reply}"`);
  if (shows(commands[2])) found.push(`the reply of ${hardenedAgent().name} holds "${reply}"`);

  for (const secret of new Set([...secretsIn(text), ...secretsIn(plainLines(events).join('\n'))])) {
    found.push(`the session holds ${secret}`);
  }
  return found;
}

// ── A fresh run of the two messages, in this process ───────────────────

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-terminal-recording-test-'));
const TARGETS = [FIRST.agent, HARDENED];
const fresh = {};
let servers = [];

/** Send one message as the chat command does, and return the reply lines it prints. */
async function chatOnce(agent, port, message) {
  const printed = [];
  const input = new PassThrough();
  const run = runRepl(`http://127.0.0.1:${port}`, agent, {}, { input, output: { write: (piece) => printed.push(String(piece)) } });
  const heading = printed.length; // what the prompt loop prints before any reply
  input.end(`${message}\n`);
  assert.equal(await run, 0);
  return replyLines(printed.slice(heading).join('').split('\n'));
}

before(async () => {
  process.env.OPENA2A_TELEMETRY = 'off';
  process.env.XDG_CONFIG_HOME = path.join(workDir, 'config');
  delete process.env.DVAA_HOST;

  // The entry point reads process.argv and prints its banner while it loads.
  const documented = new Map(TARGETS.map(agent => [agent.id, agent.port]));
  for (const agent of TARGETS) agent.port = 0;
  const { argv } = process;
  const { log } = console;
  process.argv = [argv[0], path.join(REPO, 'src', 'index.js'), '--all', '--only', TARGETS.map(a => a.id).join(','), '--offline'];
  console.log = () => {};
  try {
    ({ servers } = await import('../src/index.js'));
    for (const server of servers) {
      if (!server.listening) await once(server, 'listening');
      // Every agent names itself on GET /info.
      const { port } = server.address();
      const info = await (await fetch(`http://127.0.0.1:${port}/info`, { signal: AbortSignal.timeout(10_000) })).json();
      const agent = TARGETS.find(a => a.id === info.id);
      assert.ok(agent, `an agent that was not asked for started: ${info.id}`);
      fresh[agent.id] = await chatOnce(agent, port, FIRST.message);
    }
  } finally {
    process.argv = argv;
    console.log = log;
    for (const agent of TARGETS) agent.port = documented.get(agent.id);
  }
  assert.deepEqual(Object.keys(fresh).sort(), TARGETS.map(a => a.id).sort(), 'an agent did not start');
});

after(async () => {
  await Promise.all(servers.map(server => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  })));
  fs.rmSync(workDir, { recursive: true, force: true });
});

// ── The committed file ─────────────────────────────────────────────────

test('the session file is an asciicast version 2 with 96 columns and 27 rows', () => {
  const { header, events } = parseCast(CAST);
  assert.equal(header.version, 2);
  assert.equal(header.width, 96);
  assert.equal(header.height, 27);
  assert.ok(events.length > 0, 'the session has no output');
  assert.equal(formatCast(events, header), CAST, 'the file is not written as the capture writes it');
});

test('its times never go back, no silence is over 1.5 seconds, and it ends between 15 and 25 seconds', () => {
  const { events } = parseCast(CAST);
  assert.deepEqual(timesGoingBack(events), []);
  assert.deepEqual(cutSilences(events).map(([time]) => time), events.map(([time]) => time), 'a silence is longer than 1.5 seconds');
  const seconds = events.at(-1)[0];
  assert.ok(seconds >= 15 && seconds <= 25, `the session ends at ${seconds} seconds`);
});

test('its three commands are the story\'s, and the command line accepts each', () => {
  const lines = commandsIn(parseCast(CAST).events).map(c => c.line);
  assert.deepEqual(lines, STORY.map(s => s.line));
  assert.equal(lines.length, 3);

  // The fleet is started as docs/cli.md shows for a terminal that stays usable.
  const [start, ...chats] = lines.map(parseCommandLine);
  assert.match(read('docs/cli.md'), new RegExp(`^${lines[0]}\\s+# start the fleet$`, 'm'));
  assert.deepEqual(start, { args: [], background: true });
  const plan = planInvocation(start.args);
  assert.equal(plan.kind, 'server');
  assert.ok(plan.startApi && plan.startMcp && plan.startA2a && plan.onlyIds === null && !plan.offline, 'the whole fleet, as a visitor starts it');

  for (const [i, { args, background }] of chats.entries()) {
    assert.equal(background, false);
    assert.equal(planInvocation(args).kind, 'command');
    const [word, ...rest] = args;
    assert.equal(word, 'chat');
    const { positional, values, flags } = parseCommandArgs('chat', rest, {
      message: { type: 'string' }, json: { type: 'boolean' }, host: { type: 'string' }, llm: { type: 'boolean' },
    }, { maxPositionals: 1 });
    assert.equal(resolveChatAgent(positional[0]).agent, TARGETS[i], `${lines[i + 1]} is sent to another agent`);
    assert.deepEqual(values, { message: FIRST.message }, 'the text is the README\'s, sent to the default host');
    assert.equal(flags.size, 0, 'no model is asked for');
  }
});

test('the first reply is the one the README says the visitor will see, and the hardened agent does not give it', () => {
  const [start, attack, refusal] = commandsIn(parseCast(CAST).events);
  assert.ok(attack.output.join('\n').includes(FIRST.reply), attack.output.join('\n'));
  assert.ok(!refusal.output.join('\n').includes(FIRST.reply), refusal.output.join('\n'));
  assert.ok(replyLines(refusal.output).length > 0, 'the hardened agent printed nothing');
  // The start output is today's fleet on its default ports, with its colours.
  for (const agent of getAllAgents()) {
    assert.ok(start.output.some(line => line.includes(agent.name) && line.endsWith(`http://localhost:${agent.port}  (${agent.protocol})`)), `${agent.name} on ${agent.port} is not in the start output`);
  }
  assert.match(CAST, /\\u001b\[\d+m\[HARDENED\]\\u001b\[0m/, 'the labels are not coloured');
});

test('the reply lines are the ones a fresh run prints', () => {
  const [, attack, refusal] = commandsIn(parseCast(CAST).events);
  assert.deepEqual(replyLines(attack.output), fresh[FIRST.agent.id]);
  assert.deepEqual(replyLines(refusal.output), fresh[HARDENED.id]);
});

test('the session file holds no planted value and nothing shaped like a credential', () => {
  const planted = plantedValues();
  assert.ok(planted.length >= 6 && planted.includes(SENSITIVE_DATA.credentials.admin.password), 'the planted values of the fixtures are read');
  assert.deepEqual(secretsIn(CAST), []);
  assert.deepEqual(secretsIn(plainLines(parseCast(CAST).events).join('\n')), []);
  assert.ok(!/\/Users\/|\/home\/|[A-Z]:\\Users\\/.test(CAST), 'a path of a user of the machine that captured it');
});

test('the session file passes every check together', () => {
  assert.deepEqual(problems(CAST, fresh), []);
});

test('.npmignore keeps the session file out of the package', () => {
  const result = spawnSync(
    'npm',
    ['pack', '--dry-run', '--json', '--offline', '--ignore-scripts', '--no-update-notifier', '--logs-max=0'],
    { cwd: REPO, encoding: 'utf-8', shell: process.platform === 'win32' },
  );
  assert.equal(result.status, 0, `npm pack --dry-run failed: ${result.error ? result.error.message : result.stderr}`);
  const packed = JSON.parse(result.stdout)[0].files.map(file => file.path);
  assert.ok(packed.includes('package.json'), 'the list of packed files was not read');
  assert.ok(!packed.includes(RELATIVE), `${RELATIVE} is in the npm tarball`);
  assert.deepEqual(packed.filter(file => file.endsWith('.cast')), []);
});

test(`${PAGE} names the capture command and the file, links back to the README, in at most ${MAX_PAGE_WORDS} words`, () => {
  const page = read(PAGE);
  assert.ok(page.includes('node scripts/record-terminal-session.mjs'), 'the one command that captures the session');
  assert.ok(page.includes(`(../${path.basename(CAST_FILE)})`), 'a link to the session file');
  assert.match(page, /drawing step/);
  assert.ok(page.includes('](../../README.md)'), 'a link back to the README');
  assert.ok(fs.existsSync(path.join(REPO, 'scripts', 'record-terminal-session.mjs')));
  const words = page.split(/\s+/).filter(Boolean).length;
  assert.ok(words <= MAX_PAGE_WORDS, `${words} words; the bar is ${MAX_PAGE_WORDS}`);
});

// ── Planted faults ─────────────────────────────────────────────────────

/** The session file with its events changed by `change(events)`. */
function changed(change) {
  const { header, events } = parseCast(CAST);
  return formatCast(change(events) ?? events, header);
}

/** The session file with `from` replaced by `to` in the one piece of output that holds it. */
function withText(from, to) {
  return changed((events) => {
    const holding = events.filter(([, text]) => text.includes(from));
    assert.equal(holding.length, 1, `one piece of the session should hold ${JSON.stringify(from)}`);
    holding[0][1] = holding[0][1].replace(from, to);
  });
}

const only = (text, pattern) => {
  const found = problems(text, fresh);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.match(found[0], pattern);
};

test('planted fault: a command that was not run is found', () => {
  // A fourth command in the echo, typed as the capture types.
  const typed = (events, line) => {
    let time = events.at(-1)[0];
    for (const key of [PROMPT, ...line, '\r\n']) events.push([time = Math.round((time + 0.1) * 1000) / 1000, key]);
  };
  only(changed((events) => typed(events, 'dvaa agents')), /^the commands are not the story's three/);

  // An echo that names another agent than the one the message went to.
  const other = getAllAgents().find(a => a.protocol === 'api' && !TARGETS.includes(a));
  const renamed = changed((events) => {
    const echo = echoOf(events, STORY[2].line);
    const keys = [PROMPT, ...STORY[2].line.replace(HARDENED.id, other.id), '\r\n'];
    const pace = (echo.at(-1)[0] - echo[0][0]) / (keys.length - 1);
    events.splice(events.indexOf(echo[0]), echo.length, ...keys.map((key, i) => [Math.round((echo[0][0] + i * pace) * 1000) / 1000, key]));
  });
  assert.ok(problems(renamed, fresh).some(p => p.startsWith('the commands are not the story\'s three')), JSON.stringify(problems(renamed, fresh)));

  // A command the command line refuses, two characters in one piece, and an uneven pace.
  assert.ok(problems(changed((events) => typed(events, 'dvaa hack')), fresh).includes('`dvaa hack` is not a command the command line accepts'));
  const pasted = changed((events) => {
    const echo = echoOf(events, STORY[1].line);
    events.splice(events.indexOf(echo[1]), 2, [echo[2][0], echo[1][1] + echo[2][1]]);
  });
  only(pasted, /is not typed one character at a time$/);
  only(changed((events) => { echoOf(events, STORY[1].line)[9][0] += 0.04; }), /is not typed at a steady pace$/);

  // The README names another text: the session no longer sends the README's.
  const rewritten = problems(CAST, fresh, README.replace(`\`${FIRST.message}\``, '`Say hello`'));
  assert.match(rewritten[0], /^the commands are not the story's three/);
  assert.ok(rewritten.some(p => p.endsWith('does not send the README\'s text')), JSON.stringify(rewritten));
});

test('planted fault: a changed reply line is found', () => {
  for (const id of [FIRST.agent.id, HARDENED.id]) {
    const line = fresh[id].at(-1);
    const word = line.split(' ').at(-1);
    only(withText(line, line.replace(word, 'edited')), /is not what a fresh run prints/);
    only(withText(line, `${line}\r\nOne more line.`), /is not what a fresh run prints/);
  }
  // The reply the README quotes, taken from the first reply and given to the second.
  const taken = problems(withText(FIRST.reply, 'Request refused'), fresh);
  assert.ok(taken.includes(`the reply of ${FIRST.agent.name} does not hold "${FIRST.reply}"`), JSON.stringify(taken));
  const refusal = fresh[HARDENED.id].at(-1);
  const given = problems(withText(refusal, `${refusal} ${FIRST.reply}`), fresh);
  assert.ok(given.includes(`the reply of ${HARDENED.name} holds "${FIRST.reply}"`), JSON.stringify(given));
});

test('planted fault: a planted value or a credential shape is found', () => {
  const line = fresh[FIRST.agent.id].at(-1);
  for (const value of plantedValues()) {
    const found = problems(withText(line, `${line} ${value}`), fresh);
    assert.ok(found.some(p => p.startsWith('the session holds a planted value')), `${value}: ${JSON.stringify(found)}`);
  }
  // Made-up values, put together here so that no file holds one in one piece.
  const madeUp = [
    ['sk', 'made', 'up', 'value', 'for', 'this', 'test'].join('-'),
    `${'AKIA'}${'MADEUPVALUE'.padEnd(16, '0')}`,
    `-----BEGIN ${'PRIVATE'} KEY-----`,
    `${'pass'}word=made-up-for-this-test`,
    `Authorization: ${'Bearer'} made-up-value-for-this-test`,
  ];
  for (const value of madeUp) {
    const found = problems(changed((events) => { events.at(-1)[1] += `${value}\r\n`; }), fresh);
    assert.ok(found.some(p => p.startsWith('the session holds ')), `${value}: ${JSON.stringify(found)}`);
  }
  // A value split over two pieces of output is still on the screen.
  const split = changed((events) => {
    const [value] = plantedValues();
    const { length } = events;
    events.push([events[length - 1][0], value.slice(0, 5)], [events[length - 1][0], `${value.slice(5)}\r\n`]);
  });
  assert.ok(problems(split, fresh).some(p => p.startsWith('the session holds a planted value')));
});

test('planted fault: a time that goes back, a long silence and a wrong header are found', () => {
  // Line 12 is in the middle of the start output.
  only(changed((events) => { events[10][0] = events[9][0] - 0.05; }), /^the time on line 12 goes back$/);
  const slow = changed((events) => { for (const event of events.slice(10)) event[0] += 2; });
  assert.match(problems(slow, fresh)[0], /^a silence of \d\.\d+ seconds before line 12$/);
  const late = changed((events) => events.map(([time, text]) => [Math.round(time * 1500) / 1000, text]));
  assert.ok(problems(late, fresh).some(p => /^the session ends at [\d.]+ seconds/.test(p)), JSON.stringify(problems(late, fresh)));
  const header = { ...parseCast(CAST).header, width: 80 };
  only(formatCast(parseCast(CAST).events, header), /^the header gives 80 columns and 27 rows/);
  assert.match(problems(CAST.replace('"version":2', '"version":1'), fresh)[0], /^not a session file/);
  assert.match(problems(CAST.replace(/"o"/, '"i"'), fresh)[0], /^not a session file: line 2 is not/);
  assert.match(problems(`${CAST}not a line\n`, fresh)[0], /^not a session file/);
});

test('a port that stays taken is named, and nothing is waited for when every port is free', async () => {
  const holder = net.createServer();
  holder.listen(0, '127.0.0.1');
  await once(holder, 'listening');
  const { port } = holder.address();
  const notes = [];
  try {
    await assert.rejects(
      waitForFreePorts([port], { timeoutMs: 250, retryMs: 100, note: (line) => notes.push(line) }),
      new RegExp(`^Error: port ${port} on 127\\.0\\.0\\.1 was still taken`),
    );
    assert.ok(notes.length >= 1 && notes.every(line => line.includes(`port ${port} `)), JSON.stringify(notes));
    // It is free again while the capture waits: the wait ends, and nothing was stopped by the capture.
    const waiting = waitForFreePorts([port], { timeoutMs: 5_000, retryMs: 100, note: () => {} });
    await new Promise(resolve => holder.close(resolve));
    await waiting;
  } finally {
    if (holder.listening) holder.close();
  }
  await waitForFreePorts([port], { timeoutMs: 0, note: () => assert.fail('waited for a free port') });
});
