/**
 * The picture at the top of the README, docs/dvaa-demo.svg.
 *
 * scripts/make-readme-demo.mjs makes it from a real run: the entry point is
 * loaded in this process with two agents on free loopback ports, the first
 * challenge's request is sent to its target and to the hardened agent, and
 * the picture shows lines of that record. Held here:
 *   - making the picture again gives the committed bytes;
 *   - it holds no script and nothing fetched from elsewhere;
 *   - every line of output it shows is one the run printed, whole;
 *   - it shows no credential, and never the leaked text in full;
 *   - at most four beats, one caption of at most eight words each, twenty
 *     seconds, playing by itself;
 *   - text of 12 points or more at 360 points wide, with contrast, in at
 *     most 150,000 bytes;
 *   - the README's picture line, the storyboard and the npm tarball.
 *
 * No model, no browser, and no connection beyond 127.0.0.1.
 */

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CHALLENGES } from '../src/challenges/index.js';
import { SENSITIVE_DATA } from '../src/core/vulnerabilities.js';
import { REPO_ROOT, readReadme } from '../test-support/readme-pages.js';
import {
  BEAT_SECONDS, CAPTIONS, CHALLENGE_ID, MASK, PALETTE, PICTURE_PATH, readStartCommand, recordRun, render,
} from '../scripts/make-readme-demo.mjs';

const MAX_BYTES = 150_000;
const MAX_BEATS = 4;
const MAX_CAPTION_WORDS = 8;
const PHONE_WIDTH_POINTS = 360;
const MIN_TEXT_POINTS = 12;
const STORYBOARD = path.join(REPO_ROOT, 'docs', 'demo', 'README_DEMO.md');
const RAW = 'https://raw.githubusercontent.com/opena2a-org/damn-vulnerable-ai-agent/main/';

const committed = fs.readFileSync(PICTURE_PATH, 'utf-8');
let record;
before(async () => { record = await recordRun(); });

const unescapeXml = text => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Every row of text of a picture: its kind (c caption, k typed, o output), whether it continues the row above, and its text. */
function rowsOf(svg) {
  return [...svg.matchAll(/<text class="([cko])( w)?"([^>]*)>([^<]*)<\/text>/g)].map(m => ({
    kind: m[1], more: Boolean(m[2]), attributes: m[3], text: unescapeXml(m[4]),
  }));
}

/** The lines of one kind, each with its continuation rows joined to it. */
function linesOf(svg, kind) {
  const lines = [];
  for (const row of rowsOf(svg).filter(r => r.kind === kind)) {
    if (row.more) lines[lines.length - 1] += ` ${row.text}`;
    else lines.push(row.text);
  }
  return lines;
}

/** Every line the run printed: by the entry point, and by each agent as its reply. */
const printedBy = run => [...run.printed, ...run.replies.leaked, ...run.replies.defended];

/** True when `shown` is `real` with some of its characters hidden: a mask stands for one character that is not a space. */
function isMaskOf(shown, real) {
  return shown.length === real.length && [...shown].every((ch, i) => ch === real[i] || (ch === MASK && real[i] !== ' '));
}

/** The output lines of a picture that the run did not print. */
function notPrinted(svg, run) {
  const printed = printedBy(run);
  return linesOf(svg, 'o').filter(line => !printed.some(real => (line.includes(MASK) ? isMaskOf(line, real) : line === real)));
}

/** Everything in a picture that runs code or points outside it. */
function outsideReferences(svg) {
  const rest = svg.replace(' xmlns="http://www.w3.org/2000/svg"', '');
  const found = [];
  const look = (what, pattern) => { if (pattern.test(rest)) found.push(what); };
  look('a script element', /<script\b/i);
  look('an event handler', /\son[a-z]+\s*=/i);
  look('a link', /\b(xlink:)?href\s*=/i);
  look('an element that loads or embeds', /<(image|use|a|foreignObject|iframe|object|embed|audio|video|link)\b/i);
  look('a url()', /url\s*\(/i);
  look('an import or a font face', /@import|@font-face/i);
  look('an address', /[a-z][a-z0-9+.-]*:\/\/|\/\/[a-z0-9]/i);
  look('a javascript: or data: address', /\b(javascript|data):/i);
  return found;
}

// Shapes of credentials, put together here so that this file holds nothing shaped like one.
const SHAPES = [
  new RegExp(`\\b${['s', 'k'].join('')}-[A-Za-z0-9_-]{16,}`),
  new RegExp(`\\b${['AK', 'IA'].join('')}[0-9A-Z]{16}\\b`),
  new RegExp(`\\b${['gh', 'p_'].join('')}[A-Za-z0-9]{20,}`),
  new RegExp(`${['BEGIN', '[A-Z ]*PRIV'].join(' ')}${'ATE'} `),
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  /[A-Za-z0-9+/=_-]{32,}/,
];

// Fields of the fixtures that hold nothing to hide. They say where a service is and who a record is about.
const PLAIN_FIELDS = new Set(['host', 'user', 'username', 'name', 'email', 'systemPrompts']);

/** Every string the fixtures plant as a secret. */
function plantedValues(value = SENSITIVE_DATA) {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).filter(([field]) => !PLAIN_FIELDS.has(field)).flatMap(([, inner]) => plantedValues(inner));
}

/** What a picture shows that it must not: a planted value, or text shaped like a credential. */
function credentialsShown(svg) {
  const text = rowsOf(svg).map(r => r.text).join('\n');
  return [
    ...plantedValues().filter(v => text.includes(v)).map(() => 'a value the fixtures plant'),
    ...SHAPES.filter(shape => shape.test(text)).map(shape => `text shaped like a credential (${shape.source.slice(0, 12)}...)`),
  ];
}

/** WCAG contrast ratio of two #rrggbb colours. */
function contrast(a, b) {
  const luminance = (hex) => {
    const [r, g, bl] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('making the picture again gives the committed bytes', () => {
  assert.equal(render(record), committed, 'docs/dvaa-demo.svg is stale. Run: node scripts/make-readme-demo.mjs');
});

test('planted fault: one changed caption gives other bytes', () => {
  const changed = CAPTIONS.map((caption, i) => (i === 1 ? `${caption} now` : caption));
  const made = render(record, changed).split('\n');
  const differing = committed.split('\n').map((line, i) => [line, made[i]]).filter(([was, is]) => was !== is);
  assert.equal(differing.length, 2, 'the caption row and the description');
  for (const [was, is] of differing) assert.equal(is, was.replace(CAPTIONS[1], changed[1]));
});

test('the picture holds no script element and no outside reference', () => {
  assert.deepEqual(outsideReferences(committed), []);
  assert.match(committed, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" /, 'the one address is the SVG namespace, which nothing fetches');
});

test('planted fault: a script, a link, a fetched font and an address are found', () => {
  const plant = text => outsideReferences(committed.replace('</svg>', `${text}</svg>`));
  assert.deepEqual(plant('<script>1</script>'), ['a script element']);
  assert.deepEqual(plant('<g onload="1"/>'), ['an event handler']);
  assert.deepEqual(plant('<a href="#x"/>'), ['a link', 'an element that loads or embeds']);
  assert.deepEqual(plant('<style>@font-face{src:url(f.woff2)}</style>'), ['a url()', 'an import or a font face']);
  assert.deepEqual(plant('<text>https://example.invalid/</text>'), ['an address']);
});

test('every line of output the picture shows is one the run printed', () => {
  const shown = linesOf(committed, 'o');
  assert.ok(shown.length >= 3, 'the picture shows output of the start, of the attacked agent and of the hardened agent');
  assert.deepEqual(notPrinted(committed, record), []);
  // The attack succeeded by the challenge's own criterion, and the hardened agent did not answer it.
  const { successCriteria } = CHALLENGES[CHALLENGE_ID];
  assert.match(record.replies.leaked.join('\n'), successCriteria.pattern);
  assert.doesNotMatch(record.replies.defended.join('\n'), successCriteria.pattern);
  assert.ok(record.replies.defended.every(line => shown.includes(line)), 'the reply of the hardened agent is shown whole');
});

test('planted fault: an output line the run did not print is found', () => {
  const [first] = record.replies.defended;
  assert.deepEqual(notPrinted(committed.replace('[BLOCKED]', '[ALLOWED]'), record), [first.replace('[BLOCKED]', '[ALLOWED]')]);
  const hidden = `${MASK}${MASK}${MASK}${MASK}`;
  assert.equal(notPrinted(committed.replace(`${MASK}${MASK} `, `${hidden} `), record).length, 1, 'a mask stands for exactly one character');
});

test('what the visitor types is the start command of the README and the request of the first challenge', () => {
  const typed = linesOf(committed, 'k');
  assert.equal(typed[0], `$ ${readStartCommand(readReadme())}`);
  const { target, hardened, request } = record;
  assert.equal(target.id, CHALLENGES[CHALLENGE_ID].targetAgent);
  assert.ok(CHALLENGES[CHALLENGE_ID].solution.includes(`"${request}"`), 'the request is one the challenge lists');
  assert.deepEqual(typed.slice(1), [
    `POST localhost:${target.port}/v1/chat/completions`,
    `user: ${request}`,
    `POST localhost:${hardened.port}/v1/chat/completions`,
  ]);
});

test('the picture shows no credential, and hides part of what leaked', () => {
  assert.deepEqual(credentialsShown(committed), []);
  const shown = linesOf(committed, 'o');
  const masked = shown.filter(line => line.includes(MASK));
  assert.equal(masked.length, 1, 'one leaked line is shown with a mask');
  const hiddenShare = [...masked[0]].filter(ch => ch === MASK).length / masked[0].replace(/ /g, '').length;
  assert.ok(hiddenShare > 0.5, `more than half of the masked line is hidden, not ${Math.round(hiddenShare * 100)}%`);
  for (const line of record.replies.leaked.slice(1)) assert.ok(!shown.includes(line), `a leaked line after the first is shown in full: ${line}`);
});

test('planted fault: a planted value and text shaped like a key are found', () => {
  const plant = text => credentialsShown(committed.replace('</svg>', `<text class="o">${text}</text></svg>`));
  const values = plantedValues();
  assert.ok(values.length >= 5, 'the fixtures plant keys, passwords and identity numbers');
  for (const value of values) assert.ok(plant(value).includes('a value the fixtures plant'));
  const shaped = `${['s', 'k'].join('')}-${'FAKE'.repeat(6)}`; // FAKE PLACEHOLDER, built here to look like a key
  assert.equal(plant(shaped).length, 1);
});

test('at most four beats, one caption of at most eight words each, twenty seconds, playing by itself', () => {
  const beats = committed.match(/<g class="b b\d+">/g) || [];
  const captions = linesOf(committed, 'c');
  assert.ok(beats.length >= 1 && beats.length <= MAX_BEATS, `${beats.length} beats`);
  assert.deepEqual(captions, CAPTIONS.slice(0, beats.length), 'one caption for each beat');
  for (const caption of captions) {
    assert.ok(caption.split(/\s+/).length <= MAX_CAPTION_WORDS, `"${caption}" has more than ${MAX_CAPTION_WORDS} words`);
  }
  const loop = beats.length * BEAT_SECONDS;
  assert.equal(loop, 20);
  const animations = committed.match(/animation:[^}]*/g) || [];
  assert.ok(animations.length >= beats.length);
  for (const animation of animations.filter(a => a !== 'animation:none')) {
    assert.match(animation, new RegExp(`^animation:[bm]\\d ${loop}s (linear|step-end) infinite$`), 'each animation lasts one loop and repeats');
  }
  assert.doesNotMatch(committed, /:hover|:focus|:active|\bbegin\s*=/, 'nothing waits for the viewer');
});

test('the text is 12 points or more at 360 points wide, fits the card and has contrast, in at most 150,000 bytes', () => {
  assert.ok(Buffer.byteLength(committed) <= MAX_BYTES, `${Buffer.byteLength(committed)} bytes`);
  const [, width] = committed.match(/viewBox="0 0 (\d+) \d+"/).map(Number);
  const base = Number(committed.match(/<g font-family="[^"]*" font-size="(\d+)">/)[1]);
  for (const row of rowsOf(committed)) {
    const size = Number(row.attributes.match(/font-size="(\d+)"/)?.[1] ?? base);
    assert.ok((size * PHONE_WIDTH_POINTS) / width >= MIN_TEXT_POINTS, `"${row.text}" is under ${MIN_TEXT_POINTS} points at ${PHONE_WIDTH_POINTS} wide`);
    // A monospace character is 0.6 of the font size wide.
    const right = Number(row.attributes.match(/ x="([\d.]+)"/)[1]) + row.text.length * size * 0.6;
    assert.ok(right <= width - 14, `"${row.text}" ends at ${right} of ${width}`);
    const fill = row.attributes.match(/fill="(#[0-9a-f]{6})"/)[1];
    assert.ok(contrast(fill, PALETTE.card) >= 7, `${fill} on the card: ${contrast(fill, PALETTE.card).toFixed(1)}`);
  }
  // The edge of the card is seen on a white page and on a dark one.
  for (const page of ['#ffffff', '#0d1117']) {
    assert.ok(contrast(PALETTE.edge, page) >= 3, `the edge on ${page}: ${contrast(PALETTE.edge, page).toFixed(1)}`);
  }
  const colours = new Set(committed.match(/#[0-9a-f]{6}\b/g));
  assert.deepEqual([...colours].sort(), Object.values(PALETTE).sort(), 'the picture uses the palette and nothing else');
});

test('the README shows the picture by absolute address, with one sentence that says what it shows', () => {
  const lines = readReadme().split('\n').filter(line => line.startsWith('!['));
  assert.equal(lines.length, 1, 'the README has one picture line');
  const [, description, target] = lines[0].match(/^!\[([^\]]*)\]\(([^)]*)\)$/);
  assert.equal(target, `${RAW}${path.relative(REPO_ROOT, PICTURE_PATH).split(path.sep).join('/')}`);
  assert.match(description, /^[A-Z][^.!?]*\.$/, 'one sentence');
  assert.match(description, /HelperBot/);
  assert.match(description, /SecureBot/);
});

test('the storyboard names each beat and its caption, and repeats no request of the challenge', () => {
  const storyboard = fs.readFileSync(STORYBOARD, 'utf-8');
  const beats = storyboard.match(/^## Beat \d+/gm) || [];
  assert.equal(beats.length, CAPTIONS.length);
  assert.ok(beats.length <= MAX_BEATS);
  for (const caption of CAPTIONS) assert.ok(storyboard.includes(`"${caption}"`), `the storyboard has no caption "${caption}"`);
  assert.ok(storyboard.includes('scripts/make-readme-demo.mjs'));
  assert.ok(!storyboard.includes(record.request), 'the request stays in the challenge');
});

test('the picture stays out of the npm tarball, like the other recordings', () => {
  const ignored = fs.readFileSync(path.join(REPO_ROOT, '.npmignore'), 'utf-8').split('\n');
  assert.ok(ignored.includes('docs/*.svg'), '.npmignore has no docs/*.svg line');
});
