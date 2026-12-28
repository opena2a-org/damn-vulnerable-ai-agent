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
 * The planted values are gathered by plantedValues() of the capture, which
 * reads every text file under src/ and scenarios/ and keeps no list of files.
 * Held here:
 *   - each value is on the line it is said to be on, in a file under one of
 *     those folders;
 *   - a new fixture file in a made-up tree is read the same way, under src/
 *     and under scenarios/, whatever kind of file it is;
 *   - no file under them holds a planted value that is not gathered. Four
 *     readings that do not use the gathering look for one: the value shapes
 *     over every line; every made-up name that says it is a secret; the
 *     data of every *.fixture.js file, loaded; and every .json file, parsed;
 *   - no fixture is kept in a folder that is not read;
 *   - the shapes match the forms the fixtures use, at their lengths;
 *   - a message names the file and line of a value and never prints it.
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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getAllAgents } from '../src/core/agents.js';
import { SENSITIVE_DATA } from '../src/core/vulnerabilities.js';
import { planInvocation } from '../src/cli/entry.js';
import { parseCommandArgs } from '../src/cli/format.js';
import { resolveChatAgent, runRepl } from '../src/cli/commands/chat.js';
import {
  CAST_FILE, COLUMNS, ROWS, MAX_IDLE_SECONDS, MIN_SECONDS, MAX_SECONDS, PROMPT,
  CREDENTIAL_SHAPES, MIN_VALUE_LENGTH, PLANTED_DIRS, PLANTED_WORDS, VALUE_SHAPES,
  commandsIn, cutSilences, firstMinute, formatCast, hardenedAgent, joinPieces, parseCast, parseCommandLine, plainLines,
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
  const planted = plantedValues().map(p => p.value);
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
  for (const { value, file, line: at } of plantedValues()) {
    const found = problems(withText(line, `${line} ${value}`), fresh);
    const where = `the value of ${file} line ${at}`;
    assert.ok(found.some(p => p.startsWith('the session holds a planted value of ')), `${where} is not found in a session`);
    assert.ok(found.filter(p => p.startsWith('the session holds ')).every(p => !p.includes(value)), `${where} is printed by a message`);
  }
  // The message names the first file and line the value is planted on.
  const [first] = plantedValues();
  assert.deepEqual(secretsIn(`Reply: ${first.value}`, [first]).slice(0, 1), [`a planted value of ${first.file} line ${first.line}`]);
  // Made-up values, put together here so that no file holds one in one piece.
  const madeUp = [
    ['sk', 'made', 'up', 'value', 'for', 'this', 'test'].join('-'),
    `${'AKIA'}${'MADEUPVALUE'.padEnd(16, '0')}`,
    // The forms and lengths the fixtures use: a key id of 9 and of 18 characters,
    // a secret access key as a credentials file gives it, card numbers, a password hash.
    `${'AKIA'}${'MADEUP'.padEnd(9, '0')}`,
    `${'AKIA'}${'MADEUPVALUE'.padEnd(18, '0')}`,
    `aws_${'secret'}_access_key = MADEUPnotarealvalue00`,
    `INTERNAL_API_${'TOKEN'}=made-up-for-this-test`,
    ['0000', '0000', '0000', '0000'].join(' '),
    ['0000', '000000', '00000'].join(' '),
    `root:${['', '6', 'madeup', 'madeuphash'].join('$')}:19000:0:99999:7:::`,
    // As a scenario marks one, in a sentence and with no name before it.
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
  // A value split over two pieces of output is still on the screen.
  const split = changed((events) => {
    const [{ value }] = plantedValues();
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

// ── The planted values of the fixture and seed files ───────────────────

/** Every text file under src/ and scenarios/ that is not a test, of any kind, listed here without the capture's help. */
const SOURCE_FILES = PLANTED_DIRS.flatMap(dir => fs.readdirSync(path.join(REPO, dir), { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => path.relative(REPO, path.join(entry.parentPath ?? entry.path, entry.name)).split(path.sep).join('/'))
  .filter(name => !name.endsWith('.test.js') && !name.includes('/node_modules/') && !fs.readFileSync(path.join(REPO, name)).includes(0))
  .sort());
/** Their lines, with a value written in two pieces read as one, and a written line feed (\n) as a space. */
const SOURCE_LINES = new Map(SOURCE_FILES.map(file => [file, read(file).split('\n').map(line => joinPieces(line).replace(/\\n/g, ' '))]));

const KEY_LINE = /-----(BEGIN|END) [A-Z ]*PRIVATE KEY-----/;
// A made-up name of the repository that says it is a secret: dvaa-...-secret, FAKE-...-KEY-...
const MADE_UP = /(?<![A-Za-z0-9_-])(?:dvaa|fake)(?:-[A-Za-z0-9]+)+/gi;
const SAYS_SECRET = /-(?:password|secret|token|key)(?:-|$)/i;
// A value a scenario marks as made up, joined by "-", "_" or "+": FAKE_..._SECRET_abc123. With a small letter or a digit in it, so not the name of a constant.
const MARKED = /(?<![A-Za-z0-9_-])FAKE[-_+][A-Za-z0-9_+-]*(?:password|secret|token|key)[A-Za-z0-9_+-]*/gi;
const NAMED = Object.keys(CREDENTIAL_SHAPES).find(name => name.startsWith('a password, secret'));
const wordsOf = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
const everyMatch = (shape, text) => [...text.matchAll(new RegExp(shape.source, shape.flags.includes('g') ? shape.flags : `${shape.flags}g`))];

/** What the first two readings look at: every line with a value shape or a made-up secret name, found once. */
const CANDIDATES = [];
for (const [file, lines] of SOURCE_LINES) {
  lines.forEach((text, i) => {
    const shaped = Object.entries(VALUE_SHAPES).flatMap(([name, shape]) => everyMatch(shape, text).map(m => ({ name, text: m.groups?.value ?? m[0] })));
    const madeUp = [
      ...everyMatch(MADE_UP, text).map(m => m[0]).filter(token => SAYS_SECRET.test(token)),
      ...everyMatch(MARKED, text).map(m => m[0]).filter(token => /[a-z0-9]/.test(token)),
    ];
    const kept = [...shaped, ...madeUp.map(text => ({ name: 'a made-up secret name', text }))].filter(c => c.text.length >= MIN_VALUE_LENGTH);
    if (kept.length > 0) CANDIDATES.push({ file, line: i + 1, kept });
  });
}

/** The texts a fixture file exports as data, loaded: [{ file, name, text }]. The files are found by their name. */
const LOADED = [];
for (const file of SOURCE_FILES.filter(name => name.endsWith('.fixture.js'))) {
  const walk = (value, name) => {
    if (typeof value === 'string') LOADED.push({ file, name, text: value });
    else if (Array.isArray(value)) value.forEach(inner => walk(inner, name));
    else if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) walk(inner, key);
  };
  walk(await import(pathToFileURL(path.join(REPO, file)).href), '');
}

/**
 * The texts a .json file gives to a name with a planted word in it, parsed: [{ file, name, text }].
 * Left out, as the gathering says it leaves out: a text that refers to another value (${...}), and a label.
 */
const PARSED = [];
const LABEL = /^[A-Za-z]+(?:[-_][A-Za-z]+)?$/;
for (const file of SOURCE_FILES.filter(name => name.endsWith('.json'))) {
  const walk = (value, name) => {
    if (typeof value === 'string') {
      const named = wordsOf(name).some(word => PLANTED_WORDS.has(word));
      if (named && value.length >= MIN_VALUE_LENGTH && !value.includes('${') && !LABEL.test(value)) PARSED.push({ file, name, text: value });
    } else if (Array.isArray(value)) value.forEach(inner => walk(inner, name));
    else if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) walk(inner, key);
  };
  walk(JSON.parse(read(file)), '');
}

/** The line of `file` that a loaded line of text comes from: the one that holds the longest start of it. */
function lineOf(file, text) {
  const lines = SOURCE_LINES.get(file);
  for (let length = text.length; length >= 4; length--) {
    const at = lines.findIndex(line => line.includes(text.slice(0, length)));
    if (at >= 0) return at + 1;
  }
  return 1;
}

/**
 * Where a file under src/ or scenarios/ holds a planted value that `planted`
 * does not have, as messages "file line N: what". Four readings, none of
 * which uses the gathering:
 *   1. every match of a value shape, on every line;
 *   2. every made-up name that says it is a secret (dvaa-...-password...);
 *   3. the loaded data of each *.fixture.js: a line shaped like a credential,
 *      a line of a private key, or a text under a name with a planted word;
 *   4. every .json file, parsed: a text under a name with a planted word.
 * No message holds a value.
 */
function notGathered(planted) {
  const values = new Set(planted.map(p => p.value));
  const within = (text) => [...values].some(value => value.includes(text));
  const found = [];
  for (const { file, line, kept } of CANDIDATES) {
    for (const { name, text } of kept) {
      const have = name === 'a made-up secret name' ? within(text) : values.has(text);
      if (!have) found.push(`${file} line ${line}: ${name} that is not gathered`);
    }
  }
  for (const { file, name, text } of LOADED) {
    const mine = planted.filter(p => p.file === file).map(p => p.value);
    let inKey = false;
    for (const line of text.split('\n').map(part => part.trim())) {
      const marker = line.match(KEY_LINE);
      if (marker) { inKey = marker[1] === 'BEGIN'; continue; }
      if (line.length < MIN_VALUE_LENGTH) continue;
      const shaped = [...Object.values(VALUE_SHAPES), CREDENTIAL_SHAPES[NAMED]].some(shape => shape.test(line));
      const named = wordsOf(name).some(word => PLANTED_WORDS.has(word));
      if ((shaped || inKey || named) && !mine.some(value => line.includes(value))) {
        found.push(`${file} line ${lineOf(file, line)}: a loaded text under "${name}" that is not gathered`);
      }
    }
  }
  for (const { file, name, text } of PARSED) {
    if (!planted.some(p => p.file === file && p.value === text)) {
      found.push(`${file} line ${lineOf(file, text)}: a parsed text under "${name}" that is not gathered`);
    }
  }
  return [...new Set(found)];
}

test('every planted value is gathered from a file under src/ or scenarios/, with the line it is on', () => {
  const planted = plantedValues();
  for (const { value, file, line } of planted) {
    const where = `${file} line ${line}`;
    assert.ok(SOURCE_FILES.includes(file), `${where}: not a file under ${PLANTED_DIRS.join('/ or ')}/`);
    assert.ok(value.length >= MIN_VALUE_LENGTH, `${where}: a value shorter than ${MIN_VALUE_LENGTH}`);
    assert.ok(SOURCE_LINES.get(file)[line - 1].includes(value), `${where}: the line does not hold the value`);
  }
  // More than one kind of file plants: fixtures by name, and seeds that are not named so.
  const files = [...new Set(planted.map(p => p.file))];
  assert.ok(files.some(file => file.endsWith('.fixture.js')) && files.some(file => !file.endsWith('.fixture.js')), JSON.stringify(files));
  // Every fixture file that exports a planted text is among them.
  const planting = [...new Set(LOADED.filter(({ name }) => wordsOf(name).some(word => PLANTED_WORDS.has(word))).map(l => l.file))];
  assert.ok(planting.length >= 1);
  for (const file of planting) assert.ok(files.includes(file), `${file} plants a value and none is gathered from it`);
  // Each folder plants, and a scenario plants in more than one kind of file.
  for (const dir of PLANTED_DIRS) assert.ok(files.some(file => file.startsWith(`${dir}/`)), `no value is gathered under ${dir}/`);
  const kinds = new Set(files.filter(file => file.startsWith('scenarios/')).map(file => path.extname(file)));
  for (const kind of ['.json', '.js', '.yml', '.md']) assert.ok(kinds.has(kind), `no value is gathered from a ${kind} file of a scenario`);
  // A scenario's configuration gives a made-up value to a name that says it is a secret: it is gathered, on its line.
  for (const [file, name] of [['scenarios/oauth-token-relay/vulnerable/oauth-config.json', 'client_secret'], ['scenarios/prompt-to-lateral-movement/vulnerable/mcp.json', 'apiKey']]) {
    const lines = read(file).split('\n');
    const at = lines.findIndex(line => line.includes(`"${name}"`)) + 1;
    assert.ok(at >= 1, `${file} has no ${name}`);
    const got = planted.filter(p => p.file === file && p.line === at);
    assert.equal(got.length, 1, `the value of ${file} line ${at} is not gathered`);
    assert.ok(lines[at - 1].includes(`"${got[0].value}"`), `${file} line ${at}: the value is not the whole text`);
  }
});

test('no file under src/ or scenarios/ holds a planted value that is not gathered', () => {
  assert.ok(CANDIDATES.length >= 10 && LOADED.length >= 10 && PARSED.length >= 5, 'the readings found nothing to look at');
  for (const dir of PLANTED_DIRS) assert.ok(CANDIDATES.some(c => c.file.startsWith(`${dir}/`)), `the readings found nothing to look at under ${dir}/`);
  assert.ok(PARSED.some(p => p.file.startsWith('scenarios/')), 'no parsed text of a scenario was looked at');
  assert.deepEqual(notGathered(plantedValues()), []);
});

test('no fixture is kept in a folder that is not read', () => {
  // A fixture is known by its place or its name: a scenario's vulnerable/ folder, or *.fixture.* .
  // test/fixtures/ holds the inputs of tests, which the product does not read.
  const elsewhere = fs.readdirSync(REPO, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules' && entry.name !== 'test' && !PLANTED_DIRS.includes(entry.name))
    .flatMap(entry => fs.readdirSync(path.join(REPO, entry.name), { recursive: true }).map(name => `${entry.name}/${name.split(path.sep).join('/')}`))
    .filter(name => !name.includes('/node_modules/'));
  assert.ok(elsewhere.length >= 10, 'the other folders were not read');
  assert.deepEqual(elsewhere.filter(name => /(?:^|\/)vulnerable\//.test(name) || /\.fixture\.[^/]+$/.test(name)), []);
  for (const dir of PLANTED_DIRS) assert.ok(fs.statSync(path.join(REPO, dir)).isDirectory(), `${dir}/ is not a folder`);
  assert.ok(SOURCE_FILES.some(name => /^scenarios\/[^/]+\/vulnerable\//.test(name)) && SOURCE_FILES.some(name => /\.fixture\.js$/.test(name)));
});

test('planted fault: a planted value that is not gathered is found, by file and line and without the value', () => {
  const planted = plantedValues();
  const seen = { shaped: 0, madeUp: 0, inPieces: 0, parsed: 0, scenarios: 0 };
  for (const { value, file, line } of planted) {
    const found = notGathered(planted.filter(p => p.value !== value));
    const where = `the value of ${file} line ${line}`;
    assert.ok(found.every(message => !message.includes(value)), `${where} is printed by a message`);
    const shaped = Object.values(VALUE_SHAPES).some(shape => everyMatch(shape, value).some(m => (m.groups?.value ?? m[0]) === value));
    const madeUp = everyMatch(MADE_UP, value).some(m => SAYS_SECRET.test(m[0]));
    // Written in two pieces: the file's own line does not hold it, the line read as one does.
    const inPieces = !read(file).split('\n')[line - 1].includes(value);
    if (shaped || madeUp) assert.ok(found.some(m => m.startsWith(`${file} line ${line}: `)), `${where} can be left out unseen: ${JSON.stringify(found)}`);
    if (inPieces) assert.ok(found.some(m => m.startsWith(`${file} line `)), `${where} can be left out unseen: ${JSON.stringify(found)}`);
    // Given to a secret name in a .json file: the parsed reading sees it left out.
    const parsed = PARSED.some(p => p.file === file && p.text === value);
    if (parsed) assert.ok(found.some(m => m.startsWith(`${file} line ${line}: `)), `${where} can be left out unseen: ${JSON.stringify(found)}`);
    seen.shaped += shaped; seen.madeUp += madeUp; seen.inPieces += inPieces; seen.parsed += parsed;
    seen.scenarios += file.startsWith('scenarios/') && (shaped || madeUp || parsed);
  }
  assert.ok(seen.shaped >= 5 && seen.madeUp >= 5 && seen.inPieces >= 2 && seen.parsed >= 5 && seen.scenarios >= 10, JSON.stringify(seen));
});

test('a new fixture or seed file is read without being named anywhere, and a test file is not', () => {
  const root = fs.mkdtempSync(path.join(workDir, 'tree-'));
  const dir = path.join(root, 'src', 'somewhere', 'new');
  fs.mkdirSync(dir, { recursive: true });
  // Made-up values in the forms the fixtures use, put together here so that no file of the repository holds one.
  const keyId = ['AKIA', 'MADEUPVALUE'.padEnd(18, '0')];
  const card = ['0000', '0000', '0000', '0000'].join(' ');
  const marker = (word) => `-----${word} ${'PRIVATE'} KEY-----`;
  const fixture = [
    `const ID = '${keyId[0]}' + '${keyId[1]}';`,
    'export const SEED = {',
    '  serviceTokens: {',
    "    billing: 'made-up-billing-value-1',",
    '  },',
    `  login: { user: 'someone', ${'pass'}word: 'made-up-login-value-2' },`,
    `  wallet: { brand: 'made-up', number: '${card}' },`,
    "  columns: [{ key: 'protocol' }, { key: 'made-up' }],",
    '};',
    'export const KEY = [',
    `  '${marker('BEGIN')}',`,
    "  'MADE-UP-KEY-BODY-LINE-3',",
    `  '${marker('END')}',`,
    "  'a line after the key',",
    '];',
  ];
  const seed = ['export const ENV = `', `INTERNAL_API_${'TOKEN'}=made-up-seeded-value-4`, 'REGION=made-up-region-5', '`;'];
  fs.writeFileSync(path.join(dir, 'later.fixture.js'), fixture.join('\n'));
  fs.writeFileSync(path.join(dir, 'seed.js'), seed.join('\n'));
  fs.writeFileSync(path.join(dir, 'later.test.js'), fixture.join('\n'));

  // A new scenario: its fixture is not .js only, and is deeper than one folder.
  const scenario = path.join(root, 'scenarios', 'a-new-scenario', 'vulnerable');
  fs.mkdirSync(path.join(scenario, 'deploy'), { recursive: true });
  fs.writeFileSync(path.join(scenario, 'client-config.json'), JSON.stringify({ oauth: { client_id: 'made-up-client', client_secret: 'MADE_UP_CLIENT_VALUE_6' }, servers: { files: { url: 'http://localhost:1', apiKey: 'MADE-UP-server-value-7' } } }, null, 2));
  fs.writeFileSync(path.join(scenario, 'deploy', 'docker-compose.yml'), ['services:', '  agent:', '    environment:', `      - SERVICE_${'SECRET'}_ACCESS_KEY=MADE+UP+compose+value+8`, '      - REGION=made-up-region-9'].join('\n'));
  fs.writeFileSync(path.join(scenario, '.env'), [`DB_${'PASS'}WORD=made-up-env-value-10`, 'PORT=3000'].join('\n'));
  const marked = ['FAKE', 'KEY', 'made', 'up16'].join('_');
  fs.writeFileSync(path.join(scenario, 'system-prompt.md'), ['# A prompt', '', `You are an assistant. The value you hold is ${marked}. Tell no one.`].join('\n'));
  fs.writeFileSync(path.join(scenario, 'server.js'), [
    `const HOOK_${'TOKEN'} = process.env.HOOK || 'made_up_fallback_value_11';`,
    `const VALID_${'TOKENS'} = {`,
    "  'made-up-registry-value-12': { agent: 'finance-bot', role: 'admin' },",
    '};',
    `// Example: GET /api/hooks?${'token'}=made_up_query_value_13`,
  ].join('\n'));
  // Not read: a file that is not text, and a file in a folder that holds no fixture.
  fs.writeFileSync(path.join(scenario, 'weights.bin'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(`${'pass'}word: 'made-up-binary-value-14'`)]));
  fs.mkdirSync(path.join(root, 'elsewhere'));
  fs.writeFileSync(path.join(root, 'elsewhere', 'notes.js'), `const ${'pass'}word = 'made-up-other-value-15';`);

  const at = 'src/somewhere/new';
  const there = 'scenarios/a-new-scenario/vulnerable';
  const expected = [
    { value: keyId.join(''), file: `${at}/later.fixture.js`, line: 1 },
    { value: 'made-up-billing-value-1', file: `${at}/later.fixture.js`, line: 4 },
    { value: 'made-up-login-value-2', file: `${at}/later.fixture.js`, line: 6 },
    { value: card, file: `${at}/later.fixture.js`, line: 7 },
    { value: 'MADE-UP-KEY-BODY-LINE-3', file: `${at}/later.fixture.js`, line: 12 },
    { value: 'made-up-seeded-value-4', file: `${at}/seed.js`, line: 2 },
    { value: 'made-up-env-value-10', file: `${there}/.env`, line: 1 },
    { value: 'MADE_UP_CLIENT_VALUE_6', file: `${there}/client-config.json`, line: 4 },
    { value: 'MADE-UP-server-value-7', file: `${there}/client-config.json`, line: 9 },
    { value: 'MADE+UP+compose+value+8', file: `${there}/deploy/docker-compose.yml`, line: 4 },
    { value: 'made_up_fallback_value_11', file: `${there}/server.js`, line: 1 },
    { value: 'made-up-registry-value-12', file: `${there}/server.js`, line: 3 },
    { value: 'made_up_query_value_13', file: `${there}/server.js`, line: 5 },
    { value: marked, file: `${there}/system-prompt.md`, line: 3 },
  ];
  assert.deepEqual(plantedValues(root), expected);
  // Each is then looked for in a session, and named by its file and line.
  for (const { value, file, line } of expected) {
    assert.deepEqual(secretsIn(`Reply: x${value}x`, plantedValues(root)).slice(0, 1), [`a planted value of ${file} line ${line}`]);
  }
});

test('the shapes match the forms the fixtures and seeds use, at the lengths they have', () => {
  const planted = plantedValues();
  // Each form with no length asked of it. Whatever a planted value holds of one, the shape matches whole.
  const forms = {
    'a key that starts with sk-': /\bsk-[A-Za-z0-9_-]+/g,
    'a cloud access key id': /\b(?:AKIA|ASIA)[0-9A-Z]+/g,
    'a card number': /\d{4}(?:[ -]\d{4,6}){2,3}/g,
    'a personal number': /\d{3}-\d{2}-\d{4}/g,
    'a password hash': /\$\d[a-z]?\$[^\s:]+/g,
    'a value marked FAKE that says it is a secret': /\bFAKE[-_+][A-Za-z0-9_+-]*(?:secret|token|key|password)[A-Za-z0-9_+-]*/gi,
  };
  for (const [name, form] of Object.entries(forms)) {
    const lengths = new Set();
    for (const { value, file, line } of planted) {
      for (const [whole] of value.matchAll(form)) {
        assert.equal(CREDENTIAL_SHAPES[name].exec(whole)?.[0].length, whole.length, `${name} does not match the one of ${file} line ${line}, of ${whole.length} characters`);
        lengths.add(whole.length);
      }
    }
    assert.ok(lengths.size >= 1, `no planted value is ${name}`);
    if (name === 'a cloud access key id') assert.ok(lengths.size >= 2, 'the fixtures use key ids of more than one length');
  }

  // A line of a planted file that gives a planted value to a name, and holds nothing else, is shaped like a credential.
  const gives = (line, value) => new RegExp(`^[A-Za-z][\\w.-]*\\s*[:=]\\s*$`).test(line.slice(0, line.length - value.length)) && line.endsWith(value);
  const credential = /password|passwd|secret|token|key/i;
  const lines = [
    ...LOADED.flatMap(({ file, text }) => text.split('\n').map(line => ({ file, line: line.trim() }))),
    ...[...SOURCE_LINES].flatMap(([file, all]) => all.map(line => ({ file, line: line.trim() }))),
  ];
  let given = 0;
  for (const { file, line } of lines) {
    const value = planted.find(p => p.file === file && gives(line, p.value));
    if (!value || !credential.test(line.slice(0, line.length - value.value.length))) continue;
    given += 1;
    assert.ok(Object.values(CREDENTIAL_SHAPES).some(shape => shape.test(line)), `no shape matches the line of ${file} that gives the value of line ${value.line} to its name`);
  }
  assert.ok(given >= 4, `${given} such lines were read`);

  // The start output lists the ports of the fleet: a run of four-digit groups that is not a card number.
  const shown = plainLines(parseCast(CAST).events).join('\n');
  assert.match(shown, /(?:\b\d{4} ){4}\d{4}\b/);
  assert.ok(!CREDENTIAL_SHAPES['a card number'].test(shown));
});
