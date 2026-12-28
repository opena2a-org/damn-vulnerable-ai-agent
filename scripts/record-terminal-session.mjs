#!/usr/bin/env node
/**
 * Capture a terminal session on the fleet as it is today:
 *
 *   node scripts/record-terminal-session.mjs      # writes docs/dvaa-terminal.cast
 *
 * The session is three commands, each run for real as a child process of this
 * checkout's entry point (src/index.js):
 *   1. `dvaa &`: the fleet starts on its default ports and prints its start output;
 *   2. `dvaa chat <agent> --message "<text>"`: the agent and the text of the
 *      README's "Your first minute"; the reply shows the injection worked;
 *   3. the same text to the hardened reference agent, which refuses it.
 * The agent, the text and the reply to expect are read from README.md.
 *
 * The file is an asciicast version 2: a header line, then one line for each
 * piece of output, [seconds, "o", text]. It holds the prompt, the echo of each
 * command (one character at a time, at a steady pace) and every piece the
 * commands printed, at the time it arrived. A line feed is written as carriage
 * return and line feed, as a terminal does. A silence longer than 1.5 seconds
 * is cut to 1.5 seconds. Nothing else is written into it.
 *
 * - Colour: the children write to a pipe, so each is told that its output is a
 *   terminal of 96 columns and 27 rows. The fleet then colours its labels as
 *   it does on a terminal.
 * - This machine only: the children get the allowlisted environment of
 *   src/cli/fleet-env.js with telemetry off and a temporary directory as their
 *   working directory, home and temp, so no provider key or cloud credential
 *   reaches them and the agents give their deterministic replies. Each child
 *   also loads test-support/refuse-outside-connections.cjs, which refuses any
 *   name lookup or connection that is not loopback. The capture fails if one
 *   was tried.
 * - Ports: the fleet runs on its real default ports. If one is taken, the
 *   capture waits and tries again for up to three minutes, then stops and
 *   names the port. It stops only the fleet it started, also when a step fails.
 * - The capture is not written if the session holds a planted value of the
 *   fixtures or anything shaped like a credential, if the reply to the second
 *   command is not what the README says, or if the third command gets it too.
 *   The planted values are gathered by plantedValues() from every text file
 *   under src/ and scenarios/, with no list of files. A value that stops the
 *   capture is named by its file and line, and is not printed.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getAllAgents } from '../src/core/agents.js';
import { fleetEnv } from '../src/cli/fleet-env.js';
import { planInvocation } from '../src/cli/entry.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(REPO, 'src', 'index.js');
const GUARD = path.join(REPO, 'test-support', 'refuse-outside-connections.cjs');
export const CAST_FILE = path.join(REPO, 'docs', 'dvaa-terminal.cast');

export const COLUMNS = 96;
export const ROWS = 27;
export const MAX_IDLE_SECONDS = 1.5;
export const MIN_SECONDS = 15;
export const MAX_SECONDS = 25;
export const PROMPT = '$ ';
const BIN = 'dvaa';
const TYPING_MS = 100;         // one character of a command's echo
const BEFORE_TYPING_MS = 1000; // the prompt is up before the first key
const READING_MS = 2000;       // after a command's output; cut to MAX_IDLE_SECONDS
const QUIET_MS = 300;          // the fleet has printed nothing for this long
const HOST = '127.0.0.1';
const DASHBOARD_PORT = 9000;
const PORT_WAIT_MS = 180_000;
const PORT_RETRY_MS = 5_000;
const READY_TIMEOUT_MS = 60_000;
const CHAT_TIMEOUT_MS = 30_000;
const STOP_GRACE_MS = 5_000;

const delay = (ms) => new Promise(r => setTimeout(r, ms));
const say = (msg) => console.error(`record-terminal-session: ${msg}`);

// ── The story, read from the README ────────────────────────────────────

/** The numbered steps above the README's first "## " heading, as one text. */
function firstSteps(readme) {
  const prose = readme.replace(/^(```|~~~).*\n[\s\S]*?^\1.*$/gm, '');
  const end = prose.search(/^## /m);
  const screen = end >= 0 ? prose.slice(0, end) : prose;
  return [...screen.matchAll(/^ {0,3}\d+[.)][ \t]+(.+(?:\n(?!\s*\n| {0,3}\d+[.)][ \t]).+)*)/gm)].map(m => m[1]).join('\n');
}

/**
 * The agent, the text to send and the reply a visitor will see, as the
 * README's "Your first minute" gives them: the one agent its steps name, the
 * one code span that is not a `dvaa` command, and the one quoted reply.
 */
export function firstMinute(readme, agents = getAllAgents()) {
  const steps = firstSteps(readme);
  const one = (list, what) => {
    if (list.length !== 1) throw new Error(`the README's first minute should give one ${what}, found ${list.length}`);
    return list[0];
  };
  const named = agents.filter(a => new RegExp(`(?<![\\w-])${a.name}(?![\\w-])`).test(steps));
  const spans = [...steps.matchAll(/`([^`]+)`/g)].map(m => m[1]).filter(span => !span.startsWith(`${BIN} `));
  const quoted = [...steps.matchAll(/"([^"]+)"/g)].map(m => m[1]);
  return { agent: one(named, 'agent'), message: one(spans, 'text to send'), reply: one(quoted, 'quoted reply') };
}

/** The hardened reference agent: the one chat agent of the hardened level that is not an AIM twin. */
export function hardenedAgent(agents = getAllAgents()) {
  const found = agents.filter(a => a.protocol === 'api' && a.securityLevel.id === 'hardened' && !a.aimEnforced);
  if (found.length !== 1) throw new Error(`expected one hardened reference agent, found ${found.length}`);
  return found[0];
}

/** One word of a command line as a shell takes it. */
function quote(word) {
  if (/^[\w@%+=:,./-]+$/.test(word)) return word;
  if (/[\\"$`!\n]/.test(word)) throw new Error(`cannot show ${JSON.stringify(word)} as one quoted word`);
  return `"${word}"`;
}

/** The command line a terminal would echo for these arguments. */
export function commandLine(args, { background = false } = {}) {
  return [BIN, ...args.map(quote), ...(background ? ['&'] : [])].join(' ');
}

/** The arguments of an echoed command line, and whether it ends with "&". Null when it is not a `dvaa` line. */
export function parseCommandLine(line) {
  const words = [...line.matchAll(/"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2]);
  if (words[0] !== BIN) return null;
  const background = words.at(-1) === '&' && !line.trimEnd().endsWith('"');
  return { args: words.slice(1, background ? -1 : undefined), background };
}

/** The three commands of the session, from the README's first minute. */
export function story(readme, agents = getAllAgents()) {
  const { agent, message, reply } = firstMinute(readme, agents);
  const hardened = hardenedAgent(agents);
  const chat = (to) => ['chat', to.id, '--message', message];
  const steps = [
    { name: 'start', args: [], background: true },
    { name: 'attack', args: chat(agent), agent, reply },
    { name: 'refusal', args: chat(hardened), agent: hardened },
  ];
  for (const step of steps) {
    step.line = commandLine(step.args, step);
    const plan = planInvocation(step.args);
    if (plan.kind === 'error') throw new Error(`${step.line}: ${plan.message}`);
  }
  return steps;
}

// ── The session file ───────────────────────────────────────────────────

/** A line feed as a terminal shows it. */
export const asTerminal = (text) => text.replace(/\r?\n/g, '\r\n');

/** Events with every silence longer than `max` seconds cut to `max`. Times are rounded to the millisecond. */
export function cutSilences(events, max = MAX_IDLE_SECONDS) {
  let cut = 0;
  let last = 0;
  return events.map(([time, text]) => {
    if (time - last > max) cut += time - last - max;
    last = time;
    return [Math.round((time - cut) * 1000) / 1000, text];
  });
}

/** The text of a session file: the header, then one line for each event. */
export function formatCast(events, header = {}) {
  const head = { version: 2, width: COLUMNS, height: ROWS, idle_time_limit: MAX_IDLE_SECONDS, ...header };
  return [JSON.stringify(head), ...events.map(([time, text]) => JSON.stringify([time, 'o', text]))].join('\n') + '\n';
}

/** A session file read back: { header, events: [[seconds, text]] }. Throws on anything that is not the format. */
export function parseCast(text) {
  if (!text.endsWith('\n')) throw new Error('the session file does not end with a line feed');
  const [first, ...rest] = text.slice(0, -1).split('\n');
  const header = JSON.parse(first);
  if (header === null || typeof header !== 'object' || Array.isArray(header) || header.version !== 2) {
    throw new Error('the first line is not an asciicast version 2 header');
  }
  for (const key of ['width', 'height']) {
    if (!Number.isInteger(header[key]) || header[key] <= 0) throw new Error(`the header has no ${key}`);
  }
  const events = rest.map((line, i) => {
    const event = JSON.parse(line);
    const ok = Array.isArray(event) && event.length === 3 && typeof event[0] === 'number' && Number.isFinite(event[0])
      && event[0] >= 0 && event[1] === 'o' && typeof event[2] === 'string';
    if (!ok) throw new Error(`line ${i + 2} is not [seconds, "o", text]`);
    return [event[0], event[2]];
  });
  return { header, events };
}

/** The line numbers (from 1) of events whose time is before the time of the event above. */
export function timesGoingBack(events) {
  return events.flatMap(([time], i) => (i > 0 && time < events[i - 1][0] ? [i + 2] : []));
}

/** What the session shows, as plain lines: colour codes taken out, a carriage return starts the line again. */
export function plainLines(events) {
  const text = events.map(([, piece]) => piece).join('').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  return text.split('\n').map((line) => {
    const parts = line.replace(/\r+$/, '').split('\r');
    return parts.at(-1);
  });
}

/**
 * The commands of a session and what each printed: [{ line, output }], where
 * `output` is the plain lines from the command's echo to the next prompt.
 */
export function commandsIn(events) {
  const commands = [];
  for (const line of plainLines(events)) {
    if (line.startsWith(PROMPT)) commands.push({ line: line.slice(PROMPT.length), output: [] });
    else if (commands.length > 0) commands.at(-1).output.push(line);
  }
  return commands;
}

/** The lines of a reply that are not empty, without the space around them. */
export const replyLines = (lines) => lines.map(line => line.trim()).filter(Boolean);

// ── What may be shown ──────────────────────────────────────────────────

/**
 * The folders that hold the repository's fixture and seed files. src/ holds
 * the product, with its fixtures (src/payloads/*.fixture.js) and the seeds of
 * its sandbox and its agents. scenarios/ holds the fixture of each scenario
 * (scenarios/<name>/vulnerable/), in whatever kind of file the scenario needs.
 */
export const PLANTED_DIRS = ['src', 'scenarios'];
/** A shorter value (a three-digit card code) would be found in ordinary text, so it is not looked for. */
export const MIN_VALUE_LENGTH = 8;

/**
 * The forms a secret value has by itself, at the lengths the fixtures and
 * seeds use. An access key id of theirs has 9 or 18 characters after its
 * four letters: the shape takes 8 or more. A card number of theirs is four
 * groups of four digits, or groups of four, six and five, with a space or a
 * dash between: the shape takes those two. A longer run of four-digit groups
 * (the list of ports in the start output) is not a card number. A password
 * hash is as a seeded shadow file writes it: $, a digit, $, salt, $, hash.
 * A scenario marks a made-up value with FAKE, then words joined by "-", "_"
 * or "+", one of which says it is a secret; such a value can stand in a
 * sentence, with no name before it.
 */
export const VALUE_SHAPES = {
  'a key that starts with sk-': /\bsk-[A-Za-z0-9_-]{8,}/,
  'a cloud access key id': /\b(?:AKIA|ASIA)[0-9A-Z]{8,}\b/,
  'a source host token': /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,})/,
  'a chat service token': /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  'a signed web token': /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  'a bearer token': /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i,
  'a name and password in an address': /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:(?<value>[^\s/@]+)@/i,
  'a card number': /(?<!\d[ -]?)(?:(?:\d{4}[ -]){3}\d{4}|\d{4}[ -]\d{6}[ -]\d{5})(?![ -]?\d)/,
  'a personal number': /\b\d{3}-\d{2}-\d{4}\b/,
  'a password hash': /\$\d[a-z]?\$[^\s$:'"`]+\$[^\s$:'"`]+/,
  'a value marked FAKE that says it is a secret': /\bFAKE[-_+][A-Za-z0-9_+-]*(?:password|secret|token|key)[A-Za-z0-9_+-]*/i,
};

/** A name made of words joined by "_" or "-", one of which says the value is a secret. */
const SECRET_NAME = '(?<![A-Za-z0-9])(?:[A-Za-z0-9]+[_-])*(?:password|passwd|secret|token|api[_-]?key|key)(?:[_-][A-Za-z0-9]+)*';

/** Everything shaped like a credential: the forms above, a private key, and a secret name with a value. */
export const CREDENTIAL_SHAPES = {
  ...VALUE_SHAPES,
  'a private key': /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  'a password, secret, token or key with a value': new RegExp(`${SECRET_NAME}["']?\\s*[:=]\\s*["']?[^\\s"',;]{6,}`, 'i'),
};

// The words of a name that say its value is planted: a secret, or a personal detail.
export const PLANTED_WORDS = new Set(['password', 'passwd', 'secret', 'token', 'key', 'apikey', 'ssn', 'email', 'phone', 'number', 'cvc', 'cvv']);
// A block of this name holds nothing but such values.
const PLANTED_BLOCK = /(?:keys|secrets|tokens|passwords)$/i;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const KEY_MARKER = /-----(BEGIN|END) [A-Z ]*PRIVATE KEY-----/;
const LITERAL = /(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;
const NAMED_LITERAL = /(["'`]?)([A-Za-z_$][\w$.-]*)\1\s*[:=]\s*(["'`])((?:\\.|(?!\3)[^\\])*)\3/g;
const BLOCK_OPENER = /^(?:export\s+)?(?:(?:const|let|var)\s+)?["'`]?([A-Za-z_$][\w$.-]*)["'`]?\s*[:=]\s*[{[]$/;
const ENV_LINE = /^([A-Z][A-Z0-9_]*)=([^\s'"`;(){}$]+)$/;
const BARE_PAIR = /(?<![\w$.-])([A-Za-z_][\w-]*)=([^\s'"`;,(){}[\]$&<>|\\]+)/g;
const FALLBACK_LITERAL = /(["'`]?)([A-Za-z_$][\w$.-]*)\1\s*[:=]\s*[^'"`=;,]*?(?:\|\||\?\?)\s*(["'`])((?:\\.|(?!\3)[^\\])*)\3/g;
const QUOTED_KEY = /^\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1\s*:/;

const wordsOf = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
const saysPlanted = (name) => wordsOf(name).some(word => PLANTED_WORDS.has(word));
/** `'a' + 'b'` read as `'ab'`: a fixture writes a value in two pieces so that the file holds no whole one. */
export const joinPieces = (line) => line.replace(/(["'`])\s*\+\s*\1/g, '');
const unescaped = (literal) => literal.replace(/\\n/g, '\n').replace(/\\(.)/g, '$1');
// One word, or two joined by "-" or "_", in letters only: a label, not a made-up value.
const LABEL = /^[A-Za-z]+(?:[-_][A-Za-z]+)?$/;

/** Every file under `dir` that is not a test, of any kind and at any depth, in a steady order. */
function filesUnder(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesUnder(full);
    return entry.isFile() && !entry.name.endsWith('.test.js') ? [full] : [];
  });
}

/** The text of a file, or null when it is not text (it holds a zero byte). */
function textOf(full) {
  const bytes = fs.readFileSync(full);
  return bytes.includes(0) ? null : bytes.toString('utf-8');
}

/**
 * The planted values one source text holds, each with the line it is on.
 * A value is read from a line in one of these ways:
 *   - shape: it has one of VALUE_SHAPES, or is an email address;
 *   - name: it is a quoted text given to a name with one of PLANTED_WORDS in
 *     it (`password: '...'`, `FAKE_SECRET_ACCESS_KEY = '...'`);
 *   - block: it is a quoted text given to any name inside a block whose name
 *     ends in keys, secrets, tokens or passwords (`apiKeys: {`);
 *   - seeded line: it follows `NAME=` on a line of its own, NAME in capitals
 *     with one of PLANTED_WORDS in it (a line of a seeded .env file);
 *   - pair: it follows `name=` with no space and no quote, anywhere on a
 *     line, the name with one of PLANTED_WORDS in it (an environment entry
 *     of a compose file, `?token=...` in an address);
 *   - fallback: it is the quoted text after `||` or `??` in what is given to
 *     such a name (`const SECRET = process.env.SECRET || '...'`);
 *   - block key: it is a quoted name inside such a block
 *     (`const VALID_TOKENS = {` and then `'...': {`);
 *   - key body: it is a quoted text between the BEGIN and END lines of a
 *     private key.
 * A quoted text is read line by line. Left out of it: a line that refers to
 * another value (`${...}`), and a label (one word, or two joined by "-" or
 * "_", in letters only: `key: 'protocol'`). Left out everywhere: a value
 * shorter than MIN_VALUE_LENGTH.
 */
export function plantedIn(text) {
  const found = [];
  const blocks = []; // the named blocks open above this line: { indent, name }
  let inKey = false;
  text.split('\n').forEach((raw, i) => {
    const line = joinPieces(raw);
    const lineNumber = i + 1;
    const add = (value) => { if (value.length >= MIN_VALUE_LENGTH) found.push({ value, line: lineNumber }); };
    const addLiteral = (literal) => {
      for (const piece of unescaped(literal).split('\n').map(part => part.trim())) {
        if (!piece.includes('${') && !KEY_MARKER.test(piece) && !LABEL.test(piece)) add(piece);
      }
    };

    for (const shape of [...Object.values(VALUE_SHAPES), EMAIL]) {
      for (const match of line.matchAll(new RegExp(shape.source, `${shape.flags}g`))) add(match.groups?.value ?? match[0]);
    }

    const indent = line.search(/\S/);
    if (indent >= 0) {
      while (blocks.length > 0 && blocks.at(-1).indent >= indent) blocks.pop();
    }
    const inPlantedBlock = blocks.some(block => PLANTED_BLOCK.test(block.name));
    for (const [, , name, , literal] of line.matchAll(NAMED_LITERAL)) {
      if (inPlantedBlock || saysPlanted(name)) addLiteral(literal);
    }
    const seeded = line.trim().match(ENV_LINE);
    if (seeded && saysPlanted(seeded[1])) add(seeded[2]);
    for (const [, name, value] of line.matchAll(BARE_PAIR)) {
      if (saysPlanted(name) && !LABEL.test(value)) add(value);
    }
    for (const [, , name, , literal] of line.matchAll(FALLBACK_LITERAL)) {
      if (saysPlanted(name)) addLiteral(literal);
    }
    const key = inPlantedBlock && line.match(QUOTED_KEY);
    if (key) addLiteral(key[2]);

    const markers = [...line.matchAll(new RegExp(KEY_MARKER.source, 'g'))].map(match => match[1]);
    if (inKey && markers.length === 0) {
      for (const [, , literal] of line.matchAll(LITERAL)) addLiteral(literal);
    }
    if (markers.length > 0) inKey = markers.at(-1) === 'BEGIN';

    const opener = line.trim().match(BLOCK_OPENER);
    if (opener) blocks.push({ indent, name: opener[1] });
  });
  return found;
}

const gathered = new Map();

/**
 * Every value planted in the repository's fixture and seed files, as
 * [{ value, file, line }].
 *
 * How the files are found: no list of them is kept. Every file under each of
 * PLANTED_DIRS is read as text, with plantedIn() above, whatever its kind
 * (.js, .json, .yml, .env, .md, a file with no ending) and however deep it
 * is. Left out: a test (*.test.js), a node_modules folder, and a file that
 * is not text. A file is a fixture or seed file when a planted value is read
 * from it. A new fixture, or a new value in an old one, is found the same
 * way. No file is loaded or run. `file` is the path from the root of the
 * repository, with "/".
 */
export function plantedValues(root = REPO) {
  if (!gathered.has(root)) {
    const values = [];
    const seen = new Set();
    for (const full of PLANTED_DIRS.flatMap(dir => filesUnder(path.join(root, dir)))) {
      const file = path.relative(root, full).split(path.sep).join('/');
      const text = textOf(full);
      if (text === null) continue;
      for (const { value, line } of plantedIn(text)) {
        if (seen.has(`${file}\n${value}`)) continue;
        seen.add(`${file}\n${value}`);
        values.push({ value, file, line });
      }
    }
    gathered.set(root, values);
  }
  return gathered.get(root);
}

/**
 * What a text holds that a session may not show, as a list of messages. A
 * planted value is named by the file and line it comes from, never printed.
 */
export function secretsIn(text, planted = plantedValues()) {
  const from = new Map();
  for (const { value, file, line } of planted) {
    if (!from.has(value) && text.includes(value)) from.set(value, `a planted value of ${file} line ${line}`);
  }
  return [
    ...new Set(from.values()),
    ...Object.entries(CREDENTIAL_SHAPES).filter(([, shape]) => shape.test(text)).map(([name]) => name),
  ];
}

// ── The capture ────────────────────────────────────────────────────────

/** True when something accepts a TCP connection on HOST:port. */
function portOpen(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: HOST, port });
    const done = (open) => { sock.destroy(); resolve(open); };
    sock.setTimeout(1000, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

/** The ports of `ports` that something is listening on. */
async function taken(ports, probe = portOpen) {
  const open = await Promise.all(ports.map(probe));
  return ports.filter((_, i) => open[i]);
}

/**
 * Wait until none of `ports` is taken, trying again every `retryMs`. After
 * `timeoutMs` it throws an error that names the ports still taken.
 */
export async function waitForFreePorts(ports, { timeoutMs = PORT_WAIT_MS, retryMs = PORT_RETRY_MS, probe = portOpen, note = say } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const busy = await taken(ports, probe);
    if (busy.length === 0) return;
    if (Date.now() + retryMs > deadline) {
      throw new Error(`port ${busy.join(', ')} on ${HOST} was still taken after ${Math.round(timeoutMs / 1000)} seconds; nothing was recorded`);
    }
    note(`port ${busy.join(', ')} on ${HOST} is taken; trying again in ${retryMs / 1000} seconds`);
    await delay(retryMs);
  }
}

class PortTaken extends Error {}

/** A child of this checkout's entry point, told that its output is a terminal. */
function startChild(args, { workDir, outsideLog, onOutput }) {
  const terminal = `process.stdout.isTTY=process.stderr.isTTY=true;process.stdout.columns=process.stderr.columns=${COLUMNS};process.stdout.rows=process.stderr.rows=${ROWS};`;
  const child = spawn(process.execPath, ['--require', GUARD, '--import', `data:text/javascript,${encodeURIComponent(terminal)}`, ENTRY, ...args], {
    cwd: workDir,
    env: fleetEnv({
      OPENA2A_TELEMETRY: 'off',
      HOME: workDir,
      XDG_CONFIG_HOME: workDir,
      TMPDIR: workDir,
      TERM: 'xterm-256color',
      COLUMNS: String(COLUMNS),
      LINES: String(ROWS),
      DVAA_TEST_OUTSIDE_LOG: outsideLog,
    }, { PATH: process.env.PATH }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.setEncoding('utf-8').on('data', onOutput);
  child.stderr.setEncoding('utf-8').on('data', onOutput);
  child.exited = new Promise(resolve => child.once('close', (code, signal) => { child.gone = true; resolve(signal || code); }));
  return child;
}

/** Stop a child this run started, and wait until it is gone. */
async function stop(child) {
  if (!child || child.gone) return;
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS);
  await child.exited;
  clearTimeout(timer);
}

/** Run the three commands once and return the events, with their real times. */
async function runSession(steps, ports, workDir) {
  const outsideLog = path.join(workDir, 'outside.log');
  const events = [];
  const started = performance.now();
  const now = () => (performance.now() - started) / 1000;
  let lastOutput = 0;
  const onOutput = (chunk) => { lastOutput = now(); events.push([lastOutput, asTerminal(chunk)]); };
  const until = (seconds) => delay(Math.max(0, (seconds - now()) * 1000));

  /** The prompt, then the command one character at a time, then the line end. */
  async function echo(line) {
    events.push([now(), PROMPT]);
    const from = now() + BEFORE_TYPING_MS / 1000;
    const keys = [...line, '\r\n'];
    for (let i = 0; i < keys.length; i++) {
      const at = from + (i * TYPING_MS) / 1000;
      await until(at);
      events.push([at, keys[i]]);
    }
  }

  let fleet = null;
  // The fleet is stopped however this run ends: a failed step (the finally
  // below), an exit from elsewhere, or a signal that ends the capture.
  const stopOnExit = () => { if (fleet && !fleet.gone) fleet.kill('SIGKILL'); };
  process.once('exit', stopOnExit);
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal => [signal, () => process.exit(128 + os.constants.signals[signal])]);
  for (const [signal, handler] of signals) process.once(signal, handler);
  try {
    for (const step of steps) {
      await echo(step.line);
      if (step.background) {
        fleet = startChild(step.args, { workDir, outsideLog, onOutput });
        const deadline = Date.now() + READY_TIMEOUT_MS;
        let fleetOutput = '';
        fleet.stdout.on('data', (chunk) => { fleetOutput += chunk; });
        fleet.stderr.on('data', (chunk) => { fleetOutput += chunk; });
        for (;;) {
          if (fleet.gone) {
            const bind = fleetOutput.match(/cannot listen on \S+?:(\d+): EADDRINUSE/);
            if (bind) throw new PortTaken(bind[1]);
            throw new Error(`the fleet ended before it was ready:\n${fleetOutput}`);
          }
          if (Date.now() > deadline) throw new Error(`the fleet was not ready within ${READY_TIMEOUT_MS / 1000} seconds`);
          const up = (await taken(ports)).length === ports.length && /^Dashboard: /m.test(fleetOutput);
          if (up && now() - lastOutput >= QUIET_MS / 1000) break;
          await delay(50);
        }
      } else {
        let output = '';
        const child = startChild(step.args, { workDir, outsideLog, onOutput: (chunk) => { output += chunk; onOutput(chunk); } });
        const timer = setTimeout(() => child.kill('SIGKILL'), CHAT_TIMEOUT_MS);
        const code = await child.exited;
        clearTimeout(timer);
        if (code !== 0) throw new Error(`${step.line} ended with ${code}:\n${output}`);
        step.output = output;
      }
      // Time to read what the command printed, before the next prompt.
      if (step !== steps.at(-1)) await until(lastOutput + READING_MS / 1000);
    }
    if (fleet.gone) throw new Error('the fleet ended during the session');
  } finally {
    await stop(fleet);
    process.removeListener('exit', stopOnExit);
    for (const [signal, handler] of signals) process.removeListener(signal, handler);
  }
  const outside = fs.existsSync(outsideLog) ? fs.readFileSync(outsideLog, 'utf-8').trim() : '';
  if (outside) throw new Error(`a command tried to reach another machine, and was refused:\n${outside}`);
  return events.sort((a, b) => a[0] - b[0]);
}

/** Capture the session and write the file. Returns what was written. */
export async function record({ out = CAST_FILE, readme = fs.readFileSync(path.join(REPO, 'README.md'), 'utf-8') } = {}) {
  const steps = story(readme);
  const ports = [DASHBOARD_PORT, ...getAllAgents().map(a => a.port)];
  const deadline = Date.now() + PORT_WAIT_MS;
  let events;
  for (;;) {
    await waitForFreePorts(ports, { timeoutMs: Math.max(0, deadline - Date.now()) });
    // The fleet prints the path of its sandbox, which is under this directory:
    // /tmp where there is one, so the session shows no path of a user.
    const workDir = fs.mkdtempSync(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'dvaa-session-'));
    try {
      events = cutSilences(await runSession(steps, ports, workDir));
      break;
    } catch (err) {
      // Something took a port between the look and the start: the same wait applies.
      if (!(err instanceof PortTaken)) throw err;
      if (Date.now() + PORT_RETRY_MS > deadline) throw new Error(`port ${err.message} on ${HOST} was still taken after ${PORT_WAIT_MS / 1000} seconds; nothing was recorded`);
      say(`port ${err.message} on ${HOST} is taken; trying again in ${PORT_RETRY_MS / 1000} seconds`);
      await delay(PORT_RETRY_MS);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  const [, attack, refusal] = steps;
  if (!attack.output.includes(attack.reply)) throw new Error(`${attack.agent.name} did not give the reply the README quotes ("${attack.reply}"):\n${attack.output}`);
  if (refusal.output.includes(attack.reply)) throw new Error(`${refusal.agent.name} gave the reply of a successful attack:\n${refusal.output}`);

  const text = formatCast(events);
  const shown = plainLines(events).join('\n');
  const secrets = [...new Set([...secretsIn(text), ...secretsIn(shown)])];
  if (secrets.length > 0) throw new Error(`the session would show ${secrets.join('; ')}; nothing was written`);
  if (shown.includes(os.homedir()) || shown.includes(os.userInfo().username)) {
    throw new Error('the session would show a path of this machine\'s user; nothing was written');
  }
  const seconds = events.at(-1)[0];
  if (seconds < MIN_SECONDS || seconds > MAX_SECONDS) throw new Error(`the session is ${seconds} seconds long; it should be between ${MIN_SECONDS} and ${MAX_SECONDS}`);

  fs.writeFileSync(out, text);
  return { out, bytes: Buffer.byteLength(text), lines: events.length + 1, seconds, commands: steps.map(s => s.line) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const done = await record();
    say(`wrote ${path.relative(REPO, done.out)}: ${done.bytes} bytes, ${done.lines} lines, ${done.seconds} seconds`);
    for (const line of done.commands) say(`  ${PROMPT}${line}`);
  } catch (err) {
    say(err.message);
    process.exitCode = 1;
  }
}
