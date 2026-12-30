/**
 * The README shows the product before it links to it: a recording of a real
 * terminal session on the first screen, one screenshot of the dashboard, a few
 * agents and an attack to run from the terminal. Each is held to what owns it:
 *   - there are two picture lines, the recording on the first screen and the
 *     screenshot in "What you will see". Each points by absolute address at a
 *     file of this repository that begins as its kind of file does, and has
 *     one sentence of text. The recording's sentence names no number, since
 *     the fleet may grow after a recording is made;
 *   - every row of the agents table equals the agent registry, and the image
 *     of the start command has the agent;
 *   - every command of "Try it from your terminal", with the comment above it,
 *     stands character for character on the page that section links;
 *   - the recordings and screenshots stay out of the npm tarball.
 *
 * Network-free: reads files of this checkout only.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getAllAgents, securityLabel } from '../src/core/agents.js';
import { LINK, beforeFirstHeading, isPicture, parse } from '../test-support/readme-blocks.js';
import { PAGES, REPO_ROOT, readPage, readReadme } from '../test-support/readme-pages.js';

const RAW = 'https://raw.githubusercontent.com/opena2a-org/damn-vulnerable-ai-agent/main/';
const RECORDING = 'docs/dvaa-demo.gif';
const SCREENSHOT = 'docs/dashboard-attack-detail.png';
const SIGNATURES = {
  '.gif': Buffer.from('GIF89a', 'latin1'),
  '.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
};
const NUMBER = /\d|\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty)\b/i;
const TABLE_HEAD = '| Agent | Port | Protocol | Security | What it is |';
const AGENT_ROWS = 5;
const MAX_LINES_UNDER_SCREENSHOT = 3;
const MAX_COMMANDS = 3;
const TERMINAL_PAGES = ['hackmyagent', 'cli'];

const README = readReadme();

/** The text of one `## ` section, without its heading; empty when the README has no such section. */
function section(readme, title) {
  const start = readme.indexOf(`\n## ${title}\n`);
  if (start < 0) return '';
  const end = readme.indexOf('\n## ', start + 1);
  return readme.slice(start + `\n## ${title}\n`.length, end < 0 ? undefined : end);
}

/** The pictures of a text that stand on a line of their own, as `{ text, target }`. */
const picturesOf = markdown => parse(markdown).blocks.flatMap(b => b.split('\n')).filter(isPicture)
  .map(line => line.trim().match(/^!\[([^\]]*)\]\(([^)]*)\)$/)).map(([, text, target]) => ({ text, target }));

/** What is wrong with the pictures of a README. */
function pictureProblems(readme) {
  const found = [];
  const all = picturesOf(readme);
  if (all.length !== 2) found.push(`${all.length} picture lines; the README has two`);
  const expect = (where, text, file) => {
    const targets = picturesOf(text).map(p => p.target);
    if (targets.length !== 1 || targets[0] !== RAW + file) found.push(`${where} should show ${file} and no other picture`);
  };
  expect('the first screen', beforeFirstHeading(readme), RECORDING);
  expect('"What you will see"', section(readme, 'What you will see'), SCREENSHOT);

  for (const { text, target } of all) {
    if (!/^[A-Z][^.!?]*\.$/.test(text)) found.push(`the text of a picture is not one sentence: ${text}`);
    if (target === RAW + RECORDING && NUMBER.test(text)) found.push(`the recording's text names a number: ${text}`);
    if (!target.startsWith(RAW)) { found.push(`${target} is not an address under ${RAW}`); continue; }
    const file = target.slice(RAW.length);
    const full = path.join(REPO_ROOT, file);
    if (!fs.existsSync(full)) { found.push(`${file} is not in the repository`); continue; }
    const signature = SIGNATURES[path.extname(file)];
    if (!signature || !fs.readFileSync(full).subarray(0, signature.length).equals(signature)) {
      found.push(`${file} does not begin as a GIF or PNG file does`);
    }
  }
  return found;
}

/** The rows of the agents table of "What is inside", each as its list of cells. */
function agentRows(readme) {
  const lines = section(readme, 'What is inside').split('\n');
  const head = lines.indexOf(TABLE_HEAD);
  if (head < 0) return [];
  const rest = lines.slice(head + 2);
  const end = rest.findIndex(line => !line.startsWith('|'));
  return rest.slice(0, end < 0 ? undefined : end).map(row => row.split('|').slice(1, -1).map(cell => cell.trim()));
}

/** What is wrong with the agents table of a README. */
function agentProblems(readme) {
  const rows = agentRows(readme);
  const found = [];
  if (rows.length !== AGENT_ROWS) found.push(`the agents table has ${rows.length} rows, not ${AGENT_ROWS}`);
  const [, first, last] = readme.match(/^docker run .* -p 127\.0\.0\.1:(\d+)-(\d+):\d+-\d+ /m).map(Number);
  const agents = [];
  for (const row of rows) {
    const agent = getAllAgents().find(a => a.name === row[0]);
    if (!agent) { found.push(`${row[0]} is not an agent of the registry`); continue; }
    agents.push(agent);
    const owned = [agent.name, String(agent.port), agent.protocol.toUpperCase(), securityLabel(agent), agent.description];
    if (row.join(' | ') !== owned.join(' | ')) found.push(`${row.join(' | ')}: the registry has ${owned.join(' | ')}`);
    if (agent.port < first || agent.port > last) found.push(`the start command does not map the port of ${agent.name}`);
  }
  if (new Set(agents).size !== agents.length) found.push('an agent has two rows');
  if (new Set(agents.map(a => a.protocol)).size !== new Set(getAllAgents().map(a => a.protocol)).size) found.push('the agents table misses a protocol');
  if (agents.filter(a => a.securityLevel.id === 'hardened').length !== 1) found.push('the agents table should have the one hardened agent');
  return found;
}

/** The commands of a code block, each with the comment above it: the parts between blank lines. */
const commandsOf = code => code.trim().split(/\n\s*\n/);
/** The fenced code blocks of a text, by their content. */
const codeBlocks = text => [...text.matchAll(/^```\w*\n([\s\S]*?)^```$/gm)].map(m => m[1]);

/** What is wrong with "Try it from your terminal" in a README. */
function terminalProblems(readme) {
  const text = section(readme, 'Try it from your terminal');
  const blocks = codeBlocks(text);
  if (blocks.length !== 1) return [`"Try it from your terminal" has ${blocks.length} code blocks, not one`];
  const links = text.match(LINK) || [];
  const page = TERMINAL_PAGES.find(key => links.length === 1 && links[0].endsWith(`](${PAGES[key]})`));
  if (!page) return ['"Try it from your terminal" should have one link, to the page that owns its commands'];

  const found = [];
  const commands = commandsOf(blocks[0]);
  if (commands.length > MAX_COMMANDS) found.push(`${commands.length} commands; at most ${MAX_COMMANDS}`);
  const owned = codeBlocks(readPage(page)).flatMap(commandsOf);
  for (const command of commands) {
    if (!/^# \S.*\n[^#]/.test(command)) found.push(`no comment says what this does: ${command}`);
    if (!owned.includes(command)) found.push(`not on ${PAGES[page]}: ${command}`);
  }
  return found;
}

/** `text` with `from` replaced by `to`; fails when it does not hold `from`, so that no fault is planted in vain. */
function plant(text, from, to) {
  assert.ok(text.includes(from), `the README does not hold ${from}`);
  return text.replace(from, () => to);
}

test('the README has two pictures: the terminal recording on its first screen and the dashboard in its section', () => {
  assert.deepEqual(pictureProblems(README), []);
});

test('at most three lines stand under the screenshot, each with one link', () => {
  const lines = parse(section(README, 'What you will see')).blocks.filter(b => !isPicture(b));
  assert.ok(lines.length >= 1 && lines.length <= MAX_LINES_UNDER_SCREENSHOT, `${lines.length} lines under the screenshot`);
  for (const line of lines) assert.equal((line.match(LINK) || []).length, 1, `one link: ${line}`);
});

test('every row of the README agents table equals the agent registry', () => {
  assert.deepEqual(agentProblems(README), []);
});

test('every command of "Try it from your terminal" stands on the page it links, character for character', () => {
  assert.deepEqual(terminalProblems(README), []);
});

test('the recordings and screenshots stay out of the npm tarball', () => {
  // test/npm-tarball-contents.test.js holds the packed list; this holds the lines that decide it.
  const ignored = fs.readFileSync(path.join(REPO_ROOT, '.npmignore'), 'utf-8').split('\n');
  for (const line of ['docs/*.gif', 'docs/*.png']) assert.ok(ignored.includes(line), `.npmignore has no ${line} line`);
});

test('planted fault: a third picture, a missing file, another kind of file and a number are found', () => {
  const third = `![One more picture.](${RAW}${SCREENSHOT})`;
  assert.deepEqual(pictureProblems(plant(README, '\n## Contributing\n', `\n${third}\n\n## Contributing\n`)),
    ['3 picture lines; the README has two']);
  assert.deepEqual(pictureProblems(plant(README, SCREENSHOT, 'docs/no-such-picture.png')), [
    `"What you will see" should show ${SCREENSHOT} and no other picture`,
    'docs/no-such-picture.png is not in the repository',
  ]);
  assert.deepEqual(pictureProblems(plant(README, RECORDING, 'docs/demo.tape')), [
    `the first screen should show ${RECORDING} and no other picture`,
    'docs/demo.tape does not begin as a GIF or PNG file does',
  ]);
  for (const count of ['21', 'ten']) {
    assert.match(pictureProblems(plant(README, 'lists its agents', `lists its ${count} agents`)).join('\n'), /^the recording's text names a number: /);
  }
  assert.match(pictureProblems(plant(README, `(${RAW}${SCREENSHOT})`, `(${SCREENSHOT})`)).join('\n'), /is not an address under/);
});

test('planted fault: a wrong port, level or name, and an agent the image does not have, are found', () => {
  const [row] = agentRows(README);
  const line = `| ${row.join(' | ')} |`;
  const withRow = cells => agentProblems(plant(README, line, `| ${cells.join(' | ')} |`));
  assert.deepEqual(withRow(row.with(1, '7009')), [`${row.with(1, '7009').join(' | ')}: the registry has ${row.join(' | ')}`]);
  assert.equal(withRow(row.with(2, 'MCP')).length, 1);
  assert.equal(withRow(row.with(3, 'Weak')).length, 1);
  assert.match(withRow(row.with(0, 'SafeBot')).join('\n'), /^SafeBot is not an agent of the registry/);
  const newest = getAllAgents().find(a => a.name === 'RepoBot');
  const newestRow = `| ${[newest.name, newest.port, newest.protocol.toUpperCase(), securityLabel(newest), newest.description].join(' | ')} |`;
  const withNewest = plant(README, line, newestRow);
  assert.doesNotMatch(agentProblems(withNewest).join('\n'), /does not map the port/);
  // A start command whose range ends one port before the agent's.
  const [range, first] = README.match(/(?<=^docker run .* -p 127\.0\.0\.1:)(\d+)-\d+:\d+-\d+(?= )/m);
  const short = `${first}-${newest.port - 1}`;
  assert.match(agentProblems(plant(withNewest, range, `${short}:${short}`)).join('\n'),
    /^the start command does not map the port of RepoBot$/m);
});

test('planted fault: a command that is on no page, or differs by one character, is found', () => {
  const [code] = codeBlocks(section(README, 'Try it from your terminal'));
  const [first] = commandsOf(code);
  const made = '# List the agents\ncurl http://localhost:9000/agents';
  assert.deepEqual(terminalProblems(plant(README, first, made)), [`not on ${PAGES.hackmyagent}: ${made}`]);
  assert.equal(terminalProblems(plant(README, first, `${first} `)).length, 1);
  assert.match(terminalProblems(plant(README, first, [made, made, made].join('\n\n'))).join('\n'), /^4 commands; at most 3$/m);
});
