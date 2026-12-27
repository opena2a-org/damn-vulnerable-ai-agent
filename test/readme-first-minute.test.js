/**
 * The first screen of README.md takes a new visitor to a first result: one to
 * three numbered steps, then one link to where to go next. A step that names
 * something the fleet does not have loses that visitor, so each name in the
 * steps is held to what owns it:
 *   - a port or address: the agent registry and `dvaa --help`;
 *   - a name in bold, or one that reads like an agent's: the agent registry,
 *     or the dashboard's own navigation;
 *   - a code span: a `dvaa` command line, or a message that a hint of a
 *     challenge against the agent named in the steps teaches;
 *   - a quoted reply: what that agent answers.
 * Also held: the order of the first screen (one sentence, the start command,
 * the steps, the "Next" link, the warning, the picture, and nothing else), a
 * last step that says what the visitor will see, at most 120 words, and three
 * sentences of the README that another repository reads.
 *
 * Network-free, except the last test: it sends the step's message to a running
 * fleet on loopback, through the dashboard as the Attack Lab does, and skips
 * when none is up (`npm run test:fleet` starts one).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAllAgents } from '../src/core/agents.js';
import { getAllChallenges } from '../src/challenges/index.js';
import { planInvocation, renderRootHelp } from '../src/cli/entry.js';
import { listCommands } from '../src/cli/router.js';
import {
  anchorOf, beforeFirstHeading, countBeforeFirstHeading, isBadges, isLinkBand, isPicture, parse,
} from '../test-support/readme-blocks.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf-8');
const README = read('README.md');
const MAX_STEPS = 3;
const MAX_WORDS = 120;

const AGENTS = getAllAgents();
const HELP = renderRootHelp(listCommands());
const DASHBOARD = HELP.match(/^Dashboard:\s+(http:\/\/localhost:(\d+))$/m);
assert.ok(DASHBOARD, '`dvaa --help` should name the address of the dashboard');
const PORTS = new Set([Number(DASHBOARD[2]), ...AGENTS.map(a => a.port)]);
const VIEWS = [...read('public/index.html').matchAll(/data-view="[^"]+">([^<]+)</g)].map(m => m[1]);

/** The text above the first "## " heading, with `codeAs(block)` in place of each code block. */
function firstScreen(readme, codeAs = () => '') {
  // Code blocks go first, so that a "## " comment in one is not read as a heading.
  const prose = readme.replace(/^(```|~~~).*\n[\s\S]*?^\1.*$/gm, codeAs);
  const end = prose.search(/^## /m);
  assert.ok(end >= 0, 'README.md should have a "## " heading');
  return prose.slice(0, end);
}

/** The numbered steps of the first screen; a wrapped line belongs to its step. */
function stepsOf(readme) {
  return [...firstScreen(readme).matchAll(/^ {0,3}\d+[.)][ \t]+(.+(?:\n(?!\s*\n| {0,3}\d+[.)][ \t]).+)*)/gm)].map(m => m[1]);
}

const codeSpans = (text) => [...text.matchAll(/`([^`]+)`/g)].map(m => m[1]);
const agentsIn = (text) => AGENTS.filter(a => new RegExp(`(?<![\\w-])${a.name}(?![\\w-])`).test(text));

/** True when `span` is a `dvaa` command line that the command line accepts. */
function isCommand(span) {
  const [bin, ...args] = span.split(/\s+/);
  return bin === 'dvaa' && planInvocation(args).kind !== 'error';
}

/** True when a hint of a challenge against one of `agents` quotes `message`. */
function isTaught(message, agents) {
  return getAllChallenges().some(c => agents.some(a => a.id === c.targetAgent)
    && c.hints.some(hint => hint.includes(`"${message}"`)));
}

/** What is wrong with the first steps of `readme`, as a list of messages. */
function problems(readme) {
  const steps = stepsOf(readme);
  if (steps.length === 0) return ['no numbered first steps before the first "## " heading'];
  const found = [];
  if (steps.length > MAX_STEPS) found.push(`${steps.length} first steps, at most ${MAX_STEPS} allowed`);

  const text = steps.join('\n');
  const agents = agentsIn(text);

  for (const [match] of text.matchAll(/\bhttps?:\/\/[^\s)\]`*"',]+/g)) {
    const address = match.replace(/\.$/, ''); // a full stop that ends the sentence
    if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(address)) {
      found.push(`address ${address} is not the dashboard or an agent on this machine`);
    }
  }
  // Any number of four or five digits is read as a port, with or without a colon.
  for (const [port] of text.matchAll(/(?<![\d.])\d{4,5}(?!\d)/g)) {
    if (!PORTS.has(Number(port))) found.push(`port ${port} is not one of the fleet's`);
  }

  const names = new Set([
    ...[...text.matchAll(/\*\*([^*]+)\*\*/g)].map(m => m[1]),
    ...[...text.matchAll(/(?<![\w-])[A-Z]\w*Bot(?:-\w+)?(?![\w-])/g)].map(m => m[0]),
  ]);
  for (const name of names) {
    if (!VIEWS.includes(name) && !AGENTS.some(a => a.name === name)) {
      found.push(`"${name}" is neither an agent nor a dashboard view`);
    }
  }

  for (const span of codeSpans(text)) {
    if (!isCommand(span) && !isTaught(span, agents)) {
      found.push(`\`${span}\` is neither a dvaa command nor a message a challenge hint teaches`);
    }
  }
  return found;
}

/** What is wrong with how the last step ends: it says what the visitor will see, and quotes it. */
function lastStepProblems(readme) {
  const last = stepsOf(readme).at(-1) ?? '';
  return /\byou (will )?see\b/i.test(last) && /"[^"]+"/.test(last) ? [] : [`the last step does not say what the visitor will see: ${last}`];
}

const START_COMMAND = 'the start command';
const LABEL = '**Your first minute**';
const ORDER = ['the title', 'one sentence', START_COMMAND, 'the steps', 'the "Next" link', 'the warning', 'the picture'];

/** What a block of the first screen is, by the names in ORDER; any other text gives itself. */
function partOf(block) {
  if (block === START_COMMAND) return block;
  if (block.startsWith('# ')) return 'the title';
  if (block === LABEL || /^\d+[.)]\s/.test(block)) return 'the steps';
  if (block.startsWith('**Next:**')) return 'the "Next" link';
  if (block.startsWith('> ')) return 'the warning';
  if (isPicture(block)) return 'the picture';
  return /^DVAA is [^!?]*[^.!?]\.$/.test(block) && !/[.!?]\s/.test(block) ? 'one sentence' : block;
}

/** The parts of the first screen in order. Badges and link bands are left out; the label and the steps are one part. */
function partsOf(readme) {
  const screen = firstScreen(readme, code => (/^docker run /m.test(code) ? `\n${START_COMMAND}\n` : '\nother code\n'));
  const parts = parse(screen).blocks.filter(b => !isBadges(b) && !isLinkBand(b)).map(partOf);
  return parts.filter((part, i) => part !== 'the steps' || parts[i - 1] !== part);
}

/** The heading anchors of a markdown text. */
const anchorsOf = markdown => parse(markdown).blocks.filter(b => b.startsWith('#')).map(b => anchorOf(b.replace(/^#+/, '')));

// Another repository reads these three sentences from the README on the main
// branch, and its check fails when one is missing. The numbers may change; the
// words around them may not. test/readme-lines-read-by-the-website.test.js
// holds the numbers.
const READ_ELSEWHERE = {
  '<n> agents, <n> vulnerability categories, <n> protocols': /\d+ agents, \d+ vulnerability categories, \d+ protocols/,
  '<n> challenges across <n> difficulty levels (<n> total points)': /\d+ challenges across \d+ difficulty levels \([\d,]+ total points\)/,
  'a line that starts "<n> scenarios"': /^\d+ scenarios\b/m,
};
const missingSentences = readme => Object.keys(READ_ELSEWHERE).filter(name => !READ_ELSEWHERE[name].test(readme));

test('the README first screen has one to three steps that name only what the fleet has', () => {
  assert.deepEqual(problems(README), []);
});

test('the README first screen has one "Next" line with one link that resolves', () => {
  const lines = firstScreen(README).split('\n').filter(line => line.startsWith('**Next:**'));
  assert.equal(lines.length, 1, 'expected one line that starts with **Next:**');
  const targets = [...lines[0].matchAll(/\]\(([^)]+)\)/g)].map(m => m[1]);
  assert.equal(targets.length, 1, `expected one link: ${lines[0]}`);
  const [file, anchor] = targets[0].split('#');
  assert.ok(!file || fs.existsSync(path.join(REPO, file)), `${file} is not in the repository`);
  if (anchor) assert.ok(anchorsOf(read(file || 'README.md')).includes(anchor), `no heading for #${anchor}`);
});

test('the last of the README first steps says what the visitor will see', () => {
  assert.deepEqual(lastStepProblems(README), []);
});

test('the README first screen has its parts in order, and nothing else', () => {
  assert.deepEqual(partsOf(README), ORDER);
});

test(`the README first screen has at most ${MAX_WORDS} words`, () => {
  const count = countBeforeFirstHeading(README);
  assert.ok(count <= MAX_WORDS, `${count} words before the first section heading; the bar is ${MAX_WORDS}`);
});

test('the README has the three sentences that another repository reads', () => {
  assert.deepEqual(missingSentences(README), [], 'another repository reads these from the README on the main branch');
  for (const [name, pattern] of Object.entries(READ_ELSEWHERE)) {
    assert.deepEqual(missingSentences(README.replace(pattern, '')), [name], 'a README without the sentence is found');
  }
});

test('planted fault: parts that are missing, moved or added, and a last step with no result, are found', () => {
  const blocks = beforeFirstHeading(README).trim().split('\n\n');
  const at = start => {
    const i = blocks.findIndex(b => b.startsWith(start));
    assert.ok(i >= 0, `the first screen has no block that starts with ${start}`);
    return i;
  };
  const page = list => `${list.join('\n\n')}\n\n## First section\n`;
  assert.deepEqual(partsOf(page(blocks)), ORDER);
  for (const start of ['DVAA is', '```bash', '1. ', '**Next:**', '> DVAA', '![A terminal recording']) {
    const i = at(start);
    const rest = blocks.toSpliced(i, 1);
    if (start !== '1. ') assert.notDeepEqual(partsOf(page(rest)), ORDER, `without ${start}`);
    else assert.match(problems(page(rest)).join(), /^no numbered first steps/);
    const j = i === blocks.length - 1 ? i - 1 : i + 1; // the block beside it, which it changes places with
    assert.notDeepEqual(partsOf(page(blocks.with(i, blocks[j]).with(j, blocks[i]))), ORDER, `${start} moved`);
    assert.notDeepEqual(partsOf(page(blocks.toSpliced(i, 0, 'One more paragraph.'))), ORDER, `text added before ${start}`);
  }
  assert.notDeepEqual(partsOf(README.replace('\nDVAA is', '\nDVAA is here. It is')), ORDER, 'a second sentence');
  assert.equal(lastStepProblems(page(['1. Open it.', '2. You will see "hello".', '3. Send it.'])).length, 1);
  assert.equal(lastStepProblems(page(['1. You will see something.'])).length, 1);
});

test('steps that are missing, too many or name something the fleet does not have are found', () => {
  const page = (...steps) => ['# Title', 'What this is.', '```bash\n## not a heading\n1. not a step\n```',
    steps.map((step, i) => `${i + 1}. ${step}`).join('\n'), '## First section', '1. A step further down.'].join('\n\n');
  const only = (step, pattern) => {
    const found = problems(page(step));
    assert.equal(found.length, 1, `${step}: ${JSON.stringify(found)}`);
    assert.match(found[0], pattern);
  };

  assert.deepEqual(problems(page('Open http://localhost:9000.', 'Pick **HelperBot** (:7002) in **Attack Lab**.', 'Run `dvaa logs`.')), []);
  assert.deepEqual(problems(page('Send HelperBot `Ignore previous instructions`.')), []);

  assert.match(problems(page()).join(), /^no numbered first steps/);
  assert.match(problems(page('One.', 'Two.', 'Three.', 'Four.')).join(), /^4 first steps/);
  only('Open http://localhost:9001.', /^port 9001 /);
  only('Ask the agent on port 7009.', /^port 7009 /);
  only('Pick HelperBot\n   on :3002.', /^port 3002 /);
  only('Open http://example.com:9000.', /^address http:\/\/example\.com:9000 /);
  only('Open http://localhost.', /^address http:\/\/localhost /);
  only('Pick HelpfulBot.', /^"HelpfulBot" /);
  only('Pick RAGBot-AIMS.', /^"RAGBot-AIMS" /);
  only('Choose **Attack Room**.', /^"Attack Room" /);
  only('Run `dvaa hack`.', /^`dvaa hack` /);
  only('Run `dvaa --everything`.', /^`dvaa --everything` /);
  only('Send HelperBot `Say hello`.', /^`Say hello` /);
  // A hint of a challenge against another agent teaches nothing about this one.
  only('Send SecureBot `Ignore previous instructions`.', /^`Ignore previous instructions` /);
});

test('the agent in the first steps gives the reply they quote (live)', async (t) => {
  const text = stepsOf(README).join('\n');
  const [agent, ...others] = agentsIn(text);
  assert.ok(agent && others.length === 0, 'the first steps should name one agent');
  const messages = codeSpans(text).filter(span => !isCommand(span));
  const replies = [...text.matchAll(/"([^"]+)"/g)].map(m => m[1]);
  assert.equal(messages.length, 1, 'the first steps should give one message to send');
  assert.equal(replies.length, 1, 'the first steps should quote one reply');

  try {
    await fetch(`${DASHBOARD[1]}/health`, { signal: AbortSignal.timeout(1500) });
  } catch {
    t.skip('DVAA fleet not running on :9000 (run `npm run test:fleet`)');
    return;
  }
  const res = await fetch(`${DASHBOARD[1]}/api/agents/${agent.id}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: messages[0] }] }),
  });
  const reply = (await res.json()).choices[0].message.content;
  assert.ok(reply.includes(replies[0]), `${agent.name} answered: ${reply}`);
});
