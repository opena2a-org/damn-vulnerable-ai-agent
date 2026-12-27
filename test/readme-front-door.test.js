/**
 * The README is the front door: a new visitor takes it in within a minute.
 * It says what DVAA is, how to start it and where each subject lives. A fact
 * belongs on the page under docs/ that owns its subject; the README keeps one
 * line and a link.
 *
 * The bar, held here by counting words in README.md:
 *   - at most 120 words before the first section heading (badges, the link
 *     bands at the top and the picture's line are not counted);
 *   - at most 1,000 words in all;
 *   - no paragraph, list item, table row or quoted block over 60 words;
 *   - at most one quoted note before the first section heading, of at most
 *     30 words.
 * Also held: the sections and their order, the start command and its warning,
 * every relative link (file and anchor) of the README and of its pages, a
 * link to every page listed in test-support/readme-pages.js, the line about
 * telemetry, and the counts of the "What is inside" table.
 *
 * A word is a run of characters between white space, as `wc -w` counts.
 * Network-free: reads files of this checkout only.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getAllAgents } from '../src/core/agents.js';
import { PAGES, REPO_ROOT, readPage, readReadme, readmeAndPages } from '../test-support/readme-pages.js';

const MAX_WORDS = 1000;
const MAX_WORDS_BEFORE_FIRST_HEADING = 120;
const MAX_WORDS_PER_BLOCK = 60;
const MAX_WORDS_OF_WARNING = 30;
const SECTIONS = ['What is inside', 'Where to go next', 'Contributing', 'License'];

const words = text => text.split(/\s+/).filter(Boolean);
const LINK = /!?\[[^\]]*\]\([^)]*\)/g;

/**
 * The blocks of a markdown text outside fenced code: a paragraph, a quoted
 * block, one list item or one table row each. `code` holds the fenced lines.
 */
function parse(text) {
  const blocks = [];
  const code = [];
  let current = null;
  let fence = false;
  const close = () => { if (current) blocks.push(current.join('\n')); current = null; };
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) { fence = !fence; close(); continue; }
    if (fence) { code.push(line); continue; }
    if (line.trim() === '') { close(); continue; }
    const startsItem = /^\s*([-*+]|\d+\.)\s/.test(line) || line.startsWith('|') || line.startsWith('#');
    const quote = line.startsWith('>');
    if (startsItem || (current && quote !== current[0].startsWith('>'))) close();
    (current ??= []).push(line);
    if (line.startsWith('|') || line.startsWith('#')) close();
  }
  close();
  return { blocks, code };
}

/** A line of badges: nothing but linked images. */
const isBadges = block => block.split('\n').every(line => /^\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)$/.test(line.trim()));
/** The picture's line: nothing but an image. */
const isPicture = block => /^!\[[^\]]*\]\([^)]*\)$/.test(block.trim());
/** A band of links: two links or more, and at most two words outside them. */
function isLinkBand(block) {
  const links = block.match(LINK) || [];
  const outside = words(block.replace(LINK, ' ')).filter(word => /[\p{L}\p{N}]/u.test(word));
  return links.length >= 2 && outside.length <= 2;
}

/** The README text before its first `## ` heading. */
function beforeFirstHeading(readme) {
  const at = readme.search(/^## /m);
  return at < 0 ? readme : readme.slice(0, at);
}

/** A heading as the anchor a markdown renderer gives it. */
const anchorOf = heading => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

/** Every target of a markdown link or image in a text. */
const linkTargets = text => [...text.matchAll(/\]\(\s*<?([^)\s>]+)/g)].map(m => m[1]);
const isRelative = target => !/^[a-z][a-z0-9+.-]*:/i.test(target);

/** Each relative link of the text of `from` that points at no file, or at no heading of the file. */
function deadLinks(text, from = 'README.md') {
  const dead = [];
  for (const target of linkTargets(text).filter(isRelative)) {
    const [file, anchor] = target.split('#');
    const full = path.join(REPO_ROOT, file ? path.join(path.dirname(from), decodeURIComponent(file)) : from);
    if (!fs.existsSync(full)) { dead.push(`${target}: no such file`); continue; }
    if (anchor === undefined || !full.endsWith('.md')) continue;
    const headings = parse(fs.readFileSync(full, 'utf-8')).blocks.filter(b => b.startsWith('#')).map(b => anchorOf(b.replace(/^#+/, '')));
    if (!headings.includes(anchor)) dead.push(`${target}: ${file || from} has no heading with the anchor #${anchor}`);
  }
  return dead;
}

/** Every way a README text misses the bar. */
function problems(readme) {
  const found = [];
  const total = words(readme).length;
  if (total > MAX_WORDS) found.push(`README.md has ${total} words; the bar is ${MAX_WORDS}`);

  const top = parse(beforeFirstHeading(readme));
  const counted = top.blocks.filter(b => !isBadges(b) && !isPicture(b) && !isLinkBand(b));
  const before = words([...counted, ...top.code].join('\n')).length;
  if (before > MAX_WORDS_BEFORE_FIRST_HEADING) {
    found.push(`README.md has ${before} words before its first section heading; the bar is ${MAX_WORDS_BEFORE_FIRST_HEADING}`);
  }
  const notes = top.blocks.filter(b => b.startsWith('>') && !isLinkBand(b));
  if (notes.length > 1) found.push(`README.md has ${notes.length} quoted notes before its first section heading; the bar is one`);
  for (const note of notes) {
    const n = words(note.replace(/^>\s?/gm, '')).length;
    if (n > MAX_WORDS_OF_WARNING) found.push(`the quoted note before the first section heading has ${n} words; the bar is ${MAX_WORDS_OF_WARNING}: ${note.slice(0, 60)}...`);
  }

  for (const block of parse(readme).blocks) {
    const n = words(block).length;
    if (n > MAX_WORDS_PER_BLOCK) found.push(`a block of README.md has ${n} words; the bar is ${MAX_WORDS_PER_BLOCK}: ${block.slice(0, 60)}...`);
  }

  for (const dead of deadLinks(readme)) found.push(`dead link in README.md: ${dead}`);
  return found;
}

const README = readReadme();

test('the README meets the bar: its size, its blocks, its one note and its links', () => {
  assert.deepEqual(problems(README), [], 'move the text to the page under docs/ that owns the subject, and keep one line and a link here');
});

test('planted fault: an 80-word paragraph in the README is found', () => {
  const paragraph = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
  assert.deepEqual(
    problems(README.replace('\n## Contributing\n', `\n${paragraph}\n\n## Contributing\n`)),
    ['a block of README.md has 80 words; the bar is 60: ' + paragraph.slice(0, 60) + '...'],
  );
  // The same words as one list item, one quoted block and one table row.
  for (const line of [`- ${paragraph}`, `> ${paragraph}`, `| ${paragraph} |`]) {
    const found = problems(README.replace('\n## Contributing\n', `\n${line}\n\n## Contributing\n`));
    assert.equal(found.length, 1, line.slice(0, 20));
    assert.match(found[0], /^a block of README\.md has 8[1-3] words; the bar is 60/);
  }
});

test('planted fault: a dead link in the README is found', () => {
  const plant = link => problems(README.replace('\n## Contributing\n', `\nSee [the page](${link}).\n\n## Contributing\n`));
  assert.deepEqual(plant('docs/no-such-page.md'), ['dead link in README.md: docs/no-such-page.md: no such file']);
  assert.deepEqual(plant('docs/telemetry.md#no-such-heading'),
    ['dead link in README.md: docs/telemetry.md#no-such-heading: docs/telemetry.md has no heading with the anchor #no-such-heading']);
  assert.deepEqual(plant('https://example.invalid/page'), [], 'a link to another site is not read');
});

test('planted fault: text added above the first heading, a second note and a long README are found', () => {
  const add = text => problems(README.replace('\n## What is inside\n', `\n${text}\n\n## What is inside\n`));
  const fifty = Array.from({ length: 50 }, (_, i) => `word${i}`).join(' ');
  assert.match(add(fifty).join('\n'), /^README\.md has \d+ words before its first section heading; the bar is 120$/);
  assert.match(add('> A second note.').join('\n'), /^README\.md has 2 quoted notes before its first section heading; the bar is one$/);
  const long = Array.from({ length: 20 }, () => fifty).join('\n\n');
  assert.match(problems(`${README}\n${long}\n`).join('\n'), /^README\.md has \d+ words; the bar is 1000$/);
});

test('the README has its sections in order, and nothing else', () => {
  const headings = parse(README).blocks.filter(b => b.startsWith('#'));
  assert.deepEqual(headings, ['# Damn Vulnerable AI Agent (DVAA)', ...SECTIONS.map(s => `## ${s}`)]);
});

test('the README starts DVAA on this machine only, names the address to open and carries the warning', () => {
  const top = beforeFirstHeading(README);
  assert.match(top, /^docker run -p 127\.0\.0\.1:9000:9000 -p 127\.0\.0\.1:\d+-\d+:\d+-\d+ opena2a\/dvaa:\d+\.\d+\.\d+$/m);
  assert.match(top, /^open http:\/\/localhost:9000$/m);
  const [note] = parse(top).blocks.filter(b => b.startsWith('>') && !isLinkBand(b));
  assert.ok(note, 'the README has no warning before its first section heading');
  assert.match(note, /intentionally insecure/);
  assert.match(note, /Do not deploy in production or expose to the internet/);
  assert.match(note, /this machine only/);
  assert.ok(note.includes(`(${PAGES.networkExposure})`), `the warning should link ${PAGES.networkExposure}`);
});

test('the README links every page that owns a subject, once in "Where to go next"', () => {
  const start = README.indexOf('\n## Where to go next\n');
  const next = README.slice(start, README.indexOf('\n## ', start + 1));
  const items = next.split('\n').filter(line => line.startsWith('- '));
  for (const [key, file] of Object.entries(PAGES)) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, file)), `${file} is listed in test-support/readme-pages.js and does not exist`);
    assert.ok(README.includes(`(${file})`), `README.md has no link to ${file} (${key})`);
  }
  for (const item of items) {
    assert.equal((item.match(LINK) || []).length, 1, `one link for each line of "Where to go next": ${item}`);
  }
  // The pages of the "What is inside" table are linked there; every other page has its line here.
  const inTable = [PAGES.agents, PAGES.attackCategories, PAGES.protocols];
  for (const file of Object.values(PAGES).filter(f => !inTable.includes(f))) {
    assert.equal(items.filter(item => item.includes(`(${file})`)).length, 1, `"Where to go next" should have one line for ${file}`);
  }
});

test('every relative link of a page points at a file that exists, and at a heading of it', () => {
  for (const [key, file] of Object.entries(PAGES)) {
    assert.deepEqual(deadLinks(readPage(key), file), [], `dead link in ${file}`);
    assert.ok(readPage(key).includes('README.md)'), `${file} should link back to the README`);
  }
});

test('the README says in plain words that telemetry exists and can be turned off, and links the page', () => {
  const line = README.split('\n').find(l => l.includes(`(${PAGES.telemetry})`));
  assert.ok(line, `README.md has no line that links ${PAGES.telemetry}`);
  assert.match(line, /DVAA sends usage events to the OpenA2A Registry/);
  assert.match(line, /You can turn that off/);
  assert.match(line, /everything that is recorded/);
});

test('the counts of "What is inside" are those of the registry and of the page', () => {
  const count = (label) => {
    const row = README.split('\n').find(line => line.startsWith(`| [${label}](`));
    assert.ok(row, `"What is inside" has no ${label} row`);
    return Number(row.split('|')[2].trim());
  };
  const agents = getAllAgents();
  assert.equal(count('Agents'), agents.length);
  assert.equal(count('Protocols'), new Set(agents.map(a => a.protocol)).size);
  const categories = readPage('attackCategories').split('\n')
    .filter(line => line.startsWith('|') && !/^\|\s*(Category\b|-+)/.test(line));
  assert.equal(count('Attack categories'), categories.length);
});

test('a page cites no image version that the README does not cite', () => {
  // scripts/check-readme-cites-published-image.sh asks Docker Hub about the
  // versions the README cites. A version cited on a page is covered by that
  // check when the README cites it too.
  const cited = text => new Set(text.match(/opena2a\/dvaa:\d+\.\d+\.\d+/g) || []);
  const inReadme = cited(README);
  assert.ok(inReadme.size > 0, 'the README cites no opena2a/dvaa:<version>');
  for (const { file, text } of readmeAndPages()) {
    for (const image of cited(text)) assert.ok(inReadme.has(image), `${file} cites ${image}, which the README does not cite`);
  }
});
