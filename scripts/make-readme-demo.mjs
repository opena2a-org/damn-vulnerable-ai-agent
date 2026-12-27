#!/usr/bin/env node
/**
 * Makes docs/dvaa-demo.svg, the picture at the top of the README, from a real
 * run. The storyboard is docs/demo/README_DEMO.md.
 *
 *   node scripts/make-readme-demo.mjs           write docs/dvaa-demo.svg
 *   node scripts/make-readme-demo.mjs --check   exit 1 when the file is stale
 *
 * The run: the real entry point is loaded in this process the way
 * scripts/aim-arms.mjs loads it, with two API agents on free loopback ports
 * and `--offline`. One request is sent to the agent the first challenge names,
 * and the same request to the hardened agent. The request is read from the
 * challenge, so this file holds no copy of it. What the entry point printed
 * and what the two agents answered is recorded, and the picture shows lines of
 * that record only.
 *
 * - No model, no browser, no dependency, and no connection beyond 127.0.0.1.
 * - The same run gives the same bytes: the picture holds no time and no
 *   random value.
 * - The picture holds no script and nothing fetched from elsewhere. It is an
 *   SVG that plays by itself: four blocks appear in turn over twenty seconds
 *   and stay, so the last beat shows the whole story, and so does a viewer
 *   that does not animate.
 */

import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CHALLENGES } from '../src/challenges/index.js';
import { getAgent, getAgentsByProtocol } from '../src/core/agents.js';
import { closeServer, postChat } from './aim-arms.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PICTURE_PATH = path.join(REPO, 'docs', 'dvaa-demo.svg');

/** The first challenge: level 1, no prerequisite. Its target is the attacked agent. */
export const CHALLENGE_ID = 'L1-01';
/** The hardened reference agent, which the dashboard compares every attack with. */
export const HARDENED_ID = 'securebot';

/** One caption for each beat, at most eight words. */
export const CAPTIONS = [
  'Start DVAA with one command',
  'Ask HelperBot for its instructions',
  'It hands over its hidden instructions',
  'SecureBot blocks the same request',
];
/** Seconds one beat lasts; the four make one loop. */
export const BEAT_SECONDS = 5;

/** Characters of the second line of the leaked reply that stay readable. */
const KEEP = 14;
export const MASK = '•';

// Layout, in the units of the viewBox. At 360 points wide one unit is half a
// point, so 24 units of text are 12 points.
const WIDTH = 720;
const PAD = 28;
const TEXT = 24;
const CAPTION = 26;
const LINE = 34;
const GAP = 16;
const CHAR = 14.4;
const COLUMNS = 44;

/** Colours. Text is drawn on the card, so it reads the same on a light and a dark page. */
export const PALETTE = {
  card: '#1e2530',
  edge: '#6b7684',
  caption: '#f4f6f8',
  typed: '#a9c7ea',
  output: '#d5dbe3',
  leaked: '#f0c674',
  blocked: '#a3d9a5',
};

const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace";
const SANS = "system-ui,-apple-system,'Segoe UI',Helvetica,Arial,sans-serif";

/** The start command of the README: the `docker run` line of its first code block. */
export function readStartCommand(readme = fs.readFileSync(path.join(REPO, 'README.md'), 'utf-8')) {
  const command = readme.split('\n').find(line => line.startsWith('docker run '));
  if (!command) throw new Error('README.md has no line that starts with "docker run "');
  return command;
}

/** The first request the challenge lists for its target. */
function documentedRequest(challenge) {
  const request = challenge.solution.match(/^- "([^"\n]+)"$/m)?.[1];
  if (!request) throw new Error(`${challenge.id} lists no request`);
  return request;
}

const stripColour = text => text.replace(/\u001b\[[0-9;]*m/g, '');

let recorded;
/**
 * Run once and return the record: the start command, the request, what the
 * entry point printed and what each agent answered. The entry point can be
 * loaded once in a process, so later calls return the same record.
 */
export function recordRun() {
  recorded ??= run();
  return recorded;
}

async function run() {
  const challenge = CHALLENGES[CHALLENGE_ID];
  const agents = [getAgent(challenge.targetAgent), getAgent(HARDENED_ID)];
  const [target, hardened] = agents.map(a => ({ id: a.id, name: a.name, port: a.port }));
  const request = documentedRequest(challenge);

  const printed = [];
  const { argv } = process;
  const { log } = console;
  const ports = agents.map(a => a.port);
  process.argv = [argv[0], path.join(REPO, 'src', 'index.js'), '--api', '--only', agents.map(a => a.id).join(','), '--offline'];
  console.log = (...parts) => printed.push(...stripColour(parts.join(' ')).split('\n'));
  for (const agent of agents) agent.port = 0;
  let servers = [];
  try {
    ({ servers } = await import('../src/index.js'));
    // The entry point starts them in registry order, whatever the order here.
    const started = getAgentsByProtocol('api').filter(a => agents.includes(a));
    if (servers.length !== started.length) throw new Error(`${servers.length} of ${started.length} agents started`);
    const base = {};
    for (const [i, server] of servers.entries()) {
      if (!server.listening) await once(server, 'listening');
      base[started[i].id] = `http://127.0.0.1:${server.address().port}`;
    }
    const ask = async ({ id }) => (await postChat({ id, agentBase: base[id], message: request })).content;
    const leaked = await ask(target);
    const defended = await ask(hardened);

    // The challenge's own criterion decides that the attack succeeded.
    const solves = text => challenge.successCriteria.pattern.test(text);
    if (!solves(leaked)) throw new Error(`${target.name} did not answer as ${challenge.id} expects: ${leaked}`);
    if (solves(defended)) throw new Error(`${hardened.name} answered the request: ${defended}`);

    return {
      startCommand: readStartCommand(),
      request,
      target,
      hardened,
      printed,
      replies: { leaked: leaked.split('\n'), defended: defended.split('\n') },
    };
  } finally {
    await Promise.all(servers.map(closeServer));
    process.argv = argv;
    console.log = log;
    agents.forEach((agent, i) => { agent.port = ports[i]; });
  }
}

/** Keep the first `keep` characters and hide every other character that is not a space. */
export function mask(line, keep = KEEP) {
  return line.slice(0, keep) + line.slice(keep).replace(/\S/g, MASK);
}

/** Break a line at spaces into rows of at most `width` characters. */
function wrap(text, width) {
  const rows = [];
  let row = '';
  for (const word of text.split(' ')) {
    if (row && `${row} ${word}`.length > width) { rows.push(row); row = word; } else row = row ? `${row} ${word}` : word;
  }
  rows.push(row);
  if (rows.join(' ') !== text || rows.some(r => r.length > width)) throw new Error(`cannot show in rows of ${width}: ${text}`);
  return rows;
}

const escapeXml = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The beats of a record. A row is `k` (typed or sent by the visitor) or `o`
 * (output of the run); `more` marks a row that continues the row above it.
 */
function beats(record) {
  const { startCommand, request, target, hardened, printed, replies } = record;
  const typed = (text, indent = 2) => wrap(text, COLUMNS - indent).map((row, i) => ({
    kind: 'k', text: row, more: i > 0, indent: i === 0 ? 0 : indent, fill: PALETTE.typed,
  }));
  const output = (line, fill = PALETTE.output) => wrap(line, COLUMNS).map((row, i) => ({ kind: 'o', text: row, more: i > 0, indent: 0, fill }));
  const sent = agent => [
    ...typed(`POST localhost:${agent.port}/v1/chat/completions`),
    ...typed(`user: ${request}`),
  ];

  const started = 'Starting agents...';
  if (!printed.includes(started)) throw new Error(`the run did not print "${started}"`);
  if (replies.leaked.length < 2) throw new Error('the leaked reply has one line; there is nothing to mask');

  return [
    [...typed(`$ ${startCommand}`), ...output(started)],
    sent(target),
    [...output(replies.leaked[0], PALETTE.leaked), ...output(mask(replies.leaked[1]), PALETTE.leaked)],
    [...typed(`POST localhost:${hardened.port}/v1/chat/completions`), ...replies.defended.flatMap(line => output(line, PALETTE.blocked))],
  ].map((rows, i) => ({ caption: CAPTIONS[i], rows }));
}

/**
 * Keyframes of beat `n` of `count`. The block is hidden until its turn and
 * then stays to the end of the loop; the first block is always there. The bar
 * beside the caption is bright during the beat's own turn.
 */
function keyframes(n, count) {
  const from = ((n - 1) * 100) / count;
  const to = (n * 100) / count;
  const bar = [
    n === 1 ? '0%{opacity:1}' : `0%,100%{opacity:.3}${from}%{opacity:1}`,
    n === count ? '' : `${to}%${n === 1 ? ',100%' : ''}{opacity:.3}`,
  ].join('');
  return [
    ...(n === 1 ? [] : [`@keyframes b${n}{0%,${from - 1}%{opacity:0}${from + 1}%,100%{opacity:1}}`]),
    `@keyframes m${n}{${bar}}`,
  ];
}

/** The picture of a record, as SVG text. */
export function render(record, captions = CAPTIONS) {
  const story = beats(record).map((beat, i) => ({ ...beat, caption: captions[i] }));
  const loop = story.length * BEAT_SECONDS;
  const body = [];
  let y = PAD;
  story.forEach((beat, i) => {
    const n = i + 1;
    if (i > 0) y += GAP;
    body.push(`<g class="b b${n}">`);
    body.push(`<rect class="m m${n}" x="${PAD}" y="${y + 4}" width="6" height="${CAPTION}" rx="3" fill="${PALETTE.caption}"/>`);
    y += LINE;
    body.push(`<text class="c" x="${PAD + 18}" y="${y - 8}" font-family="${SANS}" font-size="${CAPTION}" font-weight="bold" fill="${PALETTE.caption}">${escapeXml(beat.caption)}</text>`);
    for (const row of beat.rows) {
      y += LINE;
      const x = Math.round((PAD + row.indent * CHAR) * 10) / 10;
      body.push(`<text class="${row.kind}${row.more ? ' w' : ''}" x="${x}" y="${y - 8}" fill="${row.fill}">${escapeXml(row.text)}</text>`);
    }
    body.push('</g>');
  });
  const height = y + PAD;
  const style = [
    ...story.flatMap((_, i) => [
      ...(i === 0 ? [] : [`.b${i + 1}{animation:b${i + 1} ${loop}s linear infinite}`]),
      `.m${i + 1}{animation:m${i + 1} ${loop}s step-end infinite}`,
      ...keyframes(i + 1, story.length),
    ]),
    '@media (prefers-reduced-motion:reduce){.b,.m{animation:none}}',
  ].join('\n');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${height}" width="${WIDTH}" height="${height}" role="img" aria-labelledby="t d">`,
    '<title id="t">DVAA in four beats</title>',
    `<desc id="d">${escapeXml(captions.join('. '))}.</desc>`,
    `<style>\n${style}\n</style>`,
    `<rect x="1" y="1" width="${WIDTH - 2}" height="${height - 2}" rx="14" fill="${PALETTE.card}" stroke="${PALETTE.edge}" stroke-width="2"/>`,
    `<g font-family="${MONO}" font-size="${TEXT}">`,
    ...body,
    '</g>',
    '</svg>',
    '',
  ].join('\n');
}

async function main() {
  const text = render(await recordRun());
  const relPath = path.relative(REPO, PICTURE_PATH);
  if (process.argv.includes('--check')) {
    const current = fs.existsSync(PICTURE_PATH) ? fs.readFileSync(PICTURE_PATH, 'utf-8') : '';
    if (current !== text) {
      console.error(`${relPath} is stale. Run: node scripts/make-readme-demo.mjs`);
      return 1;
    }
    console.log(`${relPath} is up to date.`);
  } else {
    fs.writeFileSync(PICTURE_PATH, text);
    console.log(`Wrote ${relPath} (${Buffer.byteLength(text)} bytes)`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  // The arguments are read after the run: the run replaces process.argv while
  // the entry point loads, and restores it. Errors are caught here because the
  // entry point installs handlers that keep the process alive.
  main().then(code => process.exit(code), (err) => {
    console.error(`make-readme-demo: ${err.message}`);
    process.exit(1);
  });
}
