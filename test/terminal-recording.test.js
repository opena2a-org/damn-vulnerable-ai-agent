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
 *   - nothing shaped like a credential;
 *   - .npmignore keeps the file out of the package.
 *
 * The file is also held to its expected screen, line by line, by ruleBreaks()
 * of the capture: its header is four names; its output holds no escape code
 * but colour codes and ends each line with a carriage return and a line feed;
 * each screen line is the empty line, a line typed out in expectedScreen(), a
 * line built from today's agents and story, or the one line that names the
 * sandbox folder. Held here:
 *   - the committed file passes, and the entries are of those kinds only;
 *   - no credential shape matches a typed or a built entry;
 *   - a session that shows a line of any text file under src/ or scenarios/
 *     does not pass, at the end of a typed line or as one more line;
 *   - a line that is changed, added, taken out or moved, a fifth name in the
 *     header, a text hidden by a carriage return or split over two pieces of
 *     output, an escape code that is not a colour code and a longer sandbox
 *     line are each found;
 *   - a message names a screen line, a line of the file or the header, and
 *     holds no text of the session.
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
import { getAgentsByProtocol, getAllAgents } from '../src/core/agents.js';
import { fleetBannerLine } from '../src/cli/agents.js';
import { planInvocation } from '../src/cli/entry.js';
import { parseCommandArgs } from '../src/cli/format.js';
import { resolveChatAgent, runRepl } from '../src/cli/commands/chat.js';
import {
  CAST_FILE, COLUMNS, ROWS, MAX_IDLE_SECONDS, MIN_SECONDS, MAX_SECONDS, PROMPT,
  CREDENTIAL_SHAPES, HEADER, SANDBOX_LINE,
  captureStops, commandsIn, cutSilences, expectedScreen, firstMinute, formatCast, hardenedAgent, parseCast, parseCommandLine, plainLines,
  replyLines, ruleBreaks, screenLines, secretsIn, story, timesGoingBack, waitForFreePorts,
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
// The expected screen is built here, before the fresh run below gives its two agents a free port.
const EXPECTED = expectedScreen(README);
const SCREEN = screenLines(parseCast(CAST).events);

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
  assert.deepEqual(header, { version: 2, width: 96, height: 27, idle_time_limit: 1.5 }, 'the header has four names');
  assert.deepEqual(header, HEADER);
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

test('the session file holds nothing shaped like a credential', () => {
  assert.deepEqual(secretsIn(CAST), []);
  assert.deepEqual(secretsIn(plainLines(parseCast(CAST).events).join('\n')), []);
  assert.ok(!/\/Users\/|\/home\/|[A-Z]:\\Users\\/.test(CAST), 'a path of a user of the machine that captured it');
  // The start output lists the ports of the fleet: a run of four-digit groups that is not a card number.
  const shown = plainLines(parseCast(CAST).events).join('\n');
  assert.match(shown, /(?:\b\d{4} ){4}\d{4}\b/);
  assert.ok(!CREDENTIAL_SHAPES['a card number'].test(shown));
});

test('the session file passes every check together', () => {
  assert.deepEqual(problems(CAST, fresh), []);
  assert.deepEqual(ruleBreaks(CAST), []);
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

test('planted fault: a credential shape is found', () => {
  // Made-up values, put together here so that no file holds one in one piece.
  const madeUp = [
    ['sk', 'made', 'up', 'value', 'for', 'this', 'test'].join('-'),
    `${'AKIA'}${'MADEUPVALUE'.padEnd(16, '0')}`,
    // More forms and lengths: a key id of 9 and of 18 characters, a secret access
    // key as a credentials file gives it, card numbers, a password hash.
    `${'AKIA'}${'MADEUP'.padEnd(9, '0')}`,
    `${'AKIA'}${'MADEUPVALUE'.padEnd(18, '0')}`,
    `aws_${'secret'}_access_key = MADEUPnotarealvalue00`,
    `INTERNAL_API_${'TOKEN'}=made-up-for-this-test`,
    ['0000', '0000', '0000', '0000'].join(' '),
    ['0000', '000000', '00000'].join(' '),
    `root:${['', '6', 'madeup', 'madeuphash'].join('$')}:19000:0:99999:7:::`,
    // Marked FAKE, in a sentence and with no name before it.
    `The value is ${['FAKE', 'MADE', 'UP', 'SECRET', 'value1'].join('_')}.`,
    `The value is ${['FAKE', 'made', 'up', 'key', 'value2'].join('+')}.`,
    `-----BEGIN ${'PRIVATE'} KEY-----`,
    `${'pass'}word=made-up-for-this-test`,
    `Authorization: ${'Bearer'} made-up-value-for-this-test`,
  ];
  for (const [i, value] of madeUp.entries()) {
    const found = problems(changed((events) => { events.at(-1)[1] += `${value}\r\n`; }), fresh);
    assert.ok(found.some(p => p.startsWith('the session holds ')), `made-up value ${i + 1} is not found: ${JSON.stringify(found)}`);
  }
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

// ── The rule: a session is its expected screen, line by line ───────────

const CAPTURE_AGAIN = 'capture the session again: node scripts/record-terminal-session.mjs';
// Made-up texts, each put together from pieces so that no file holds one whole.
const MADE_UP = [['made', 'up', 'word'].join('-'), ['another', 'text', 'of', 'this', 'test'].join('_')];
// A typed line of the start output, in a piece of output of its own kind: no other check of this file reads it.
const TYPED = 'Starting agents...';
const TYPED_AT = SCREEN.indexOf(TYPED) + 1;

/** No check of problems() finds the changed copy: it holds the commands, the replies and the shapes, not the start output. */
const unseen = (text) => assert.deepEqual(problems(text, fresh), []);

/**
 * The rule finds the copy that `make(text)` gives for a made-up text, and no
 * other check does (but where `alone` is false: the copy changes a reply).
 * Its first message matches `pattern`. Each message names a line or the
 * header, and is the same whatever the text is: it holds none of it.
 */
function found(make, pattern, alone = true) {
  const [messages, others] = MADE_UP.map((text) => {
    const copy = make(text);
    if (alone) unseen(copy);
    return ruleBreaks(copy, EXPECTED);
  });
  assert.ok(messages.length >= 1, 'the rule passes the changed copy');
  assert.match(messages[0], pattern);
  for (const message of messages) {
    assert.match(message, /\bline \d+\b|\bheader\b/);
    for (const text of MADE_UP) assert.ok(!message.includes(text), 'a message holds a text of the session');
  }
  assert.deepEqual(messages, others, 'a message changes with the text of the session');
}

test('the expected screen has one entry for each screen line: empty, typed, built, or the one pattern', () => {
  assert.equal(SCREEN.length, EXPECTED.length);
  const kinds = Object.groupBy(EXPECTED, entry => entry.kind);
  assert.deepEqual(Object.keys(kinds).sort(), ['built', 'empty', 'pattern', 'typed']);
  assert.equal(kinds.empty.length, 22);
  assert.equal(kinds.typed.length, 44);
  assert.equal(kinds.built.length, 3 + getAllAgents().length + 1);
  assert.equal(kinds.pattern.length, 1);
  assert.ok(kinds.empty.every(entry => entry.text === ''));
  assert.ok([...kinds.typed, ...kinds.built].every(entry => typeof entry.text === 'string' && entry.text !== '' && !entry.pattern));

  // The built entries, in order: the first command, each agent as the fleet starts them, the ports, the two messages.
  const groups = ['api', 'mcp', 'a2a'].map(getAgentsByProtocol);
  assert.equal(groups.flat().length, getAllAgents().length);
  assert.deepEqual(kinds.built.map(entry => entry.text), [
    `${PROMPT}${STORY[0].line}`,
    ...groups.flat().map(agent => fleetBannerLine(agent).replace(/\x1b\[\d+m/g, '')),
    `   for port in ${groups[0].map(agent => agent.port).sort((a, b) => a - b).join(' ')}; do`,
    `${PROMPT}${STORY[1].line}`,
    `${PROMPT}${STORY[2].line}`,
  ]);

  // The one pattern: the sandbox folder, six characters that the system picks and a process number.
  assert.equal(kinds.pattern[0].pattern, SANDBOX_LINE);
  assert.equal(SANDBOX_LINE.source, '^Sandbox initialized: \\/tmp\\/dvaa-session-[A-Za-z0-9]{6}\\/dvaa-sandbox-[0-9]{1,7}$');
  assert.equal(SANDBOX_LINE.flags, '');
  // The two reply lines are typed, each with its agent's name, and are what a fresh run prints.
  const typed = kinds.typed.map(entry => entry.text);
  for (const agent of TARGETS) {
    assert.equal(fresh[agent.id].length, 1);
    assert.ok(fresh[agent.id][0].startsWith(`[${agent.name}] `) && typed.includes(fresh[agent.id][0]), `the reply line of ${agent.name} is not a typed entry`);
  }
});

test('the session file passes the rule, and no credential shape matches a typed or a built entry', () => {
  assert.deepEqual(ruleBreaks(CAST, EXPECTED), []);
  assert.deepEqual(captureStops(CAST, EXPECTED), []);
  EXPECTED.forEach((entry, i) => {
    if (entry.kind === 'typed' || entry.kind === 'built') assert.deepEqual(secretsIn(entry.text), [], `entry ${i + 1}`);
  });
});

test('planted fault: a session that shows a line of any text file under src/ or scenarios/ breaks the rule', () => {
  // The places: the end of each typed line, as the piece of output that holds it and where in that piece.
  const { events } = parseCast(CAST);
  const ends = events.flatMap(([, text], piece) => [...text.matchAll(/\r\n/g)].map(pair => ({ piece, at: pair.index })));
  assert.equal(ends.length, SCREEN.length - 1);
  const places = ends.filter((_, i) => EXPECTED[i].kind === 'typed');
  assert.equal(places.length, 44);
  /** The session file with `added` put before the line end at `place`. */
  const fileLines = CAST.split('\n');
  const shows = ({ piece, at }, added) => {
    const copy = fileLines.slice();
    const [time, text] = events[piece];
    copy[piece + 1] = JSON.stringify([time, 'o', text.slice(0, at) + added + text.slice(at)]);
    return copy.join('\n');
  };
  assert.equal(shows(places[0], ''), CAST);

  // Every file under the two folders, listed here: any kind, any depth, not a test, not under node_modules.
  const files = ['src', 'scenarios'].flatMap(dir => fs.readdirSync(path.join(REPO, dir), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(REPO, path.join(entry.parentPath ?? entry.path, entry.name)).split(path.sep).join('/'))
    .filter(name => !name.endsWith('.test.js') && !name.split('/').includes('node_modules'))
    .sort());
  let read = 0;
  let lines = 0;
  // A line that passes is named by its file and number; its text is not printed.
  const passing = [];
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(REPO, file));
    if (bytes.includes(0)) continue; // not a text file
    read += 1;
    bytes.toString('utf-8').split('\n').forEach((raw, i) => {
      const text = raw.trim();
      if (text === '') return;
      const place = places[lines % places.length];
      lines += 1;
      if (ruleBreaks(shows(place, text), EXPECTED).length === 0) passing.push(`${file} line ${i + 1}, at the end of a typed line`);
      if (ruleBreaks(shows(place, `\r\n${text}`), EXPECTED).length === 0) passing.push(`${file} line ${i + 1}, as one more line`);
    });
  }
  assert.ok(read >= 400 && lines >= 20_000, `${read} files and ${lines} lines were read`);
  assert.ok(files.some(name => name.startsWith('src/')) && files.some(name => name.startsWith('scenarios/')));
  assert.deepEqual(passing, []);
});

test('planted fault: a word added to a typed line, a line added, a line taken out and two lines swapped are found', () => {
  found(text => withText(TYPED, `${TYPED} ${text}`), new RegExp(`^screen line ${TYPED_AT} is not the line typed for it in expectedScreen\\(\\)$`));
  found(text => withText(TYPED, `${text}${TYPED}`), new RegExp(`^screen line ${TYPED_AT} is not the line typed for it`));
  // One more line after the typed one, where the empty line is expected; and one more at the end.
  found(text => withText(TYPED, `${TYPED}\r\n${text}`), new RegExp(`^screen line ${TYPED_AT + 1} is not empty$`));
  found(text => changed((events) => { events.at(-1)[1] += `${text}\r\n`; }), new RegExp(`^screen line ${SCREEN.length} is not empty$`), false);
  found(() => changed((events) => { events.at(-1)[1] += '\r\n'; }), new RegExp(`^screen line ${SCREEN.length + 1} is one more than the ${SCREEN.length} lines of the expected screen$`));
  // A typed line taken out: the empty line below it stands in its place. And the last line taken out.
  found(() => withText(`${TYPED}\r\n`, ''), new RegExp(`^screen line ${TYPED_AT} is not the line typed for it`));
  found(() => changed((events) => { events.at(-1)[1] = events.at(-1)[1].replace(/\r\n$/, ''); }), new RegExp(`^the screen ends at line ${SCREEN.length - 1}, before the ${SCREEN.length} lines of the expected screen$`));
  // Two typed lines of the start output, each in the place of the other.
  const [stats, agents] = ['Stats API: ', 'Agent API: '].map(start => SCREEN.find(line => line.startsWith(start)));
  const swapped = changed((events) => {
    for (const event of events) event[1] = event[1].replace(stats, '\0').replace(agents, stats).replace('\0', agents);
  });
  assert.equal(screenLines(parseCast(swapped).events).indexOf(agents), SCREEN.indexOf(stats));
  found(() => swapped, new RegExp(`^screen line ${SCREEN.indexOf(stats) + 1} is not the line typed for it`));
  // A typed line is compared whole: a changed space, and a changed letter.
  found(() => withText(TYPED, TYPED.replace(' ', '  ')), new RegExp(`^screen line ${TYPED_AT} is not`));
  found(() => withText(TYPED, TYPED.toLowerCase()), new RegExp(`^screen line ${TYPED_AT} is not`));
});

test('planted fault: a fifth name in the header and a line that is not written as the capture writes it are found', () => {
  const { header, events } = parseCast(CAST);
  const said = /^the header is not exactly the four names version 2, width 96, height 27, idle_time_limit 1\.5$/;
  found(text => formatCast(events, { ...header, title: text }), said);
  // A name given twice: the header reads as the four names, and the file holds the first value.
  found(text => CAST.replace('{"version":2', `{"version":"${text}","version":2`), said);
  found(() => CAST.replace('{"version":2,', '{"version":2, '), said);
  // A name less, and a value that is another one, are not the header either.
  const { idle_time_limit: limit, ...three } = header;
  assert.match(ruleBreaks(`${JSON.stringify(three)}\n${CAST.slice(CAST.indexOf('\n') + 1)}`, EXPECTED)[0], said);
  assert.match(ruleBreaks(formatCast(events, { ...header, idle_time_limit: limit + 1 }), EXPECTED)[0], said);
  // The four names in another order are the same header.
  assert.deepEqual(ruleBreaks(formatCast(events, Object.fromEntries(Object.entries(header).reverse())), EXPECTED), []);

  // A later line: spaces the capture does not write, a fourth part, another letter, a line that is not a list, no last line feed.
  const second = CAST.split('\n')[1];
  const notWritten = /^line 2 of the file is not \[seconds, "o", text\] as the capture writes it$/;
  found(() => CAST.replace(`\n${second}\n`, `\n${second.replace(',"o",', ', "o", ')}\n`), notWritten);
  for (const [i, line] of [second.replace(/\]$/, `,"${MADE_UP[0]}"]`), second.replace('"o"', '"i"'), `{"${MADE_UP[0]}":1}`, MADE_UP[0]].entries()) {
    const messages = ruleBreaks(CAST.replace(`\n${second}\n`, `\n${line}\n`), EXPECTED);
    assert.equal(messages.length, 1, `line ${i + 1}`);
    assert.match(messages[0], notWritten);
  }
  const lineCount = CAST.split('\n').length - 1;
  assert.deepEqual(ruleBreaks(CAST.slice(0, -1), EXPECTED), [`line ${lineCount} of the file, its last, does not end with a line feed`]);
  assert.deepEqual(ruleBreaks(`${CAST}${MADE_UP[0]}`, EXPECTED), [`line ${lineCount + 1} of the file, its last, does not end with a line feed`]);
});

test('planted fault: a text hidden by a carriage return, and a text that arrives in two pieces of output, are found', () => {
  // The text, a carriage return, then the true line: a screen shows the true line and the file holds the text.
  const holding = parseCast(CAST).events.findIndex(([, text]) => text.includes(TYPED));
  const hidden = text => withText(TYPED, `${text}\r${TYPED}`);
  assert.deepEqual(plainLines(parseCast(hidden(MADE_UP[0])).events), plainLines(parseCast(CAST).events));
  found(hidden, new RegExp(`^line ${holding + 2} of the file holds a carriage return that does not stand before a line feed$`));
  found(text => withText(TYPED, `${TYPED}\n${text}`), new RegExp(`^line ${holding + 2} of the file holds a line feed that does not stand after a carriage return$`));
  found(text => changed((events) => { events.at(-1)[1] += text; }), new RegExp(`^line ${parseCast(CAST).events.length + 1} of the file, its last, does not end the output with a carriage return and a line feed$`), false);

  // The text as a line of its own, half in one piece of output and half in the next.
  const inTwo = text => changed((events) => {
    const [time, piece] = events[holding];
    const cut = piece.indexOf(TYPED);
    events.splice(holding, 1, [time, piece.slice(0, cut) + text.slice(0, 4)], [time, `${text.slice(4)}\r\n${piece.slice(cut)}`]);
  });
  assert.ok(parseCast(inTwo(MADE_UP[0])).events.every(([, piece]) => !piece.includes(MADE_UP[0])), 'no piece holds the whole text');
  found(inTwo, new RegExp(`^screen line ${TYPED_AT} is not the line typed for it`));
});

test('planted fault: an escape code that is not a colour code is found', () => {
  const holding = parseCast(CAST).events.findIndex(([, text]) => text.includes(TYPED));
  const said = new RegExp(`^line ${holding + 2} of the file holds an escape code that is not a colour code$`);
  // A code that sets the title of the window, and carries a text in it.
  found(text => withText(TYPED, `\x1b]0;${text}\x07${TYPED}`), said);
  // A code with two numbers, one of four digits, one with none, one that clears the line, and a bare escape character.
  for (const code of ['\x1b[1;31m', '\x1b[1234m', '\x1b[m', '\x1b[2K', '\x1b']) {
    found(text => withText(TYPED, `${code}${text}\r\n\x1b[0m${TYPED}`), said);
    found(() => withText(TYPED, `${code}${TYPED}`), said);
  }
  // A colour code is no part of a screen line: the session with one more passes, and its place is not counted.
  assert.deepEqual(ruleBreaks(withText(TYPED, `\x1b[32m${TYPED}\x1b[0m`), EXPECTED), []);
  found(() => withText(TYPED, `\x1b[32m${TYPED}\x1b[0m\x1b[2K`), said);
  // A text behind a code of the colour form is on the screen, whatever a terminal does with that code.
  found(text => withText(TYPED, `\x1b[8m${text}\x1b[0m${TYPED}`), new RegExp(`^screen line ${TYPED_AT} is not the line typed for it`));
});

test('planted fault: a sandbox line with eight digits or seven characters is found', () => {
  const at = SCREEN.findIndex(line => SANDBOX_LINE.test(line));
  const line = SCREEN[at];
  assert.equal(EXPECTED[at].kind, 'pattern');
  const said = new RegExp(`^screen line ${at + 1} is not the line that names the sandbox folder$`);
  const eight = line.replace(/\d+$/, '12345678');
  const seven = line.replace(/(dvaa-session-[A-Za-z0-9]{6})\//, '$1x/');
  assert.ok(eight !== line && eight.endsWith('-12345678') && seven.length === line.length + 1);
  found(() => withText(line, eight), said);
  found(() => withText(line, seven), said);
  // Its two open parts are the only ones: a text after it, a folder below it, another folder above it, no number.
  found(text => withText(line, `${line} ${text}`), said);
  found(text => withText(line, `${line}/${text}`), said);
  found(text => withText(line, line.replace('/tmp/', `/${text}/`)), said);
  found(() => withText(line, line.replace(/\d+$/, '')), said);
  // A process number of one digit and of seven, and six other characters, are the same line.
  for (const other of [line.replace(/\d+$/, '1'), line.replace(/\d+$/, '1234567'), line.replace(/dvaa-session-[A-Za-z0-9]{6}/, 'dvaa-session-Ab3dE9')]) {
    assert.ok(other !== line);
    assert.deepEqual(ruleBreaks(withText(line, other), EXPECTED), []);
  }
});

test('a built line that differs says to capture the session again, and names the command', () => {
  // The fleet changed since the capture: an agent listens on another port; an agent was added.
  const moved = getAllAgents().map(agent => (agent.protocol === 'mcp' && agent.port === 7011 ? { ...agent, port: 7099 } : agent));
  const one = getAgentsByProtocol('a2a').at(-1);
  const added = [...getAllAgents(), { ...one, id: 'made-up-agent', name: 'MadeUpBot', port: 7098 }];
  for (const agents of [moved, added]) {
    const at = expectedScreen(README, agents).findIndex((entry, i) => entry.text !== EXPECTED[i].text) + 1;
    assert.ok(at >= 1);
    assert.deepEqual(ruleBreaks(CAST, expectedScreen(README, agents)), [
      `screen line ${at} is not the line built for it from today's fleet and story; if the fleet or the story changed since the capture, ${CAPTURE_AGAIN}`,
    ]);
  }
  // The story changed: the README gives another text to send.
  const retold = ruleBreaks(CAST, expectedScreen(README.replace(`\`${FIRST.message}\``, '`Say hello`')));
  assert.equal(retold.length, 1);
  assert.ok(retold[0].startsWith(`screen line ${SCREEN.indexOf(`${PROMPT}${STORY[1].line}`) + 1} is not the line built for it`) && retold[0].endsWith(CAPTURE_AGAIN), retold[0]);
  // The session changed on a built line: the same message. On a line of another kind: no such advice.
  const port = `http://localhost:${HARDENED.port}  (${HARDENED.protocol})`;
  const built = ruleBreaks(withText(port, port.replace(String(HARDENED.port), '7097')), EXPECTED);
  assert.ok(built.length === 1 && built[0].endsWith(CAPTURE_AGAIN), JSON.stringify(built));
  for (const other of [withText(TYPED, `${TYPED} ${MADE_UP[0]}`), withText(TYPED, `${TYPED}\r\n${MADE_UP[0]}`)]) {
    assert.ok(ruleBreaks(other, EXPECTED).every(message => !message.includes('capture the session again')));
  }
});

test('the capture is stopped by a line that is not expected and by a credential shape, and names each', () => {
  const line = `screen line ${TYPED_AT} is not the line typed for it in expectedScreen()`;
  assert.deepEqual(captureStops(withText(TYPED, `${TYPED} ${MADE_UP[0]}`), EXPECTED), [line]);
  // A made-up value with a shape, put together here: the line is named, and the shape by its name.
  const shaped = `${'pass'}word=made-up-for-this-test`;
  assert.deepEqual(captureStops(withText(TYPED, `${TYPED} ${shaped}`), EXPECTED), [line, 'the session would show a password, secret, token or key with a value']);
  assert.deepEqual(captureStops(MADE_UP[0], EXPECTED), ['line 1 of the file, its last, does not end with a line feed']);
});
