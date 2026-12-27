/**
 * The top of README.md speaks to someone who has never used DVAA: what it is,
 * the command to start, one warning, a picture. A note for an upgrade, about
 * a release or about who publishes the image belongs in the section that owns
 * its subject. These checks keep the stretch between the title band and the
 * first "## " heading short: at most MAX_WORDS words of prose and at most one
 * quoted block.
 *
 * Network-free: reads README.md only.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_WORDS = 90;
const MAX_QUOTES = 1;

/** The words a reader sees as prose: link texts count, images and link targets do not. */
function wordsOf(text) {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .split(/\s+/)
    .filter(word => /[\p{L}\p{N}]/u.test(word));
}

/**
 * True for a block of the title band: the title itself, or a row of badges or
 * links. Such a row has at most one word outside its links, the product's own
 * name in the row of sibling projects.
 */
function isTitleBand(block) {
  if (block.startsWith('# ')) return true;
  const outsideLinks = block
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]\([^)]*\)/g, ' ');
  return wordsOf(outsideLinks).length <= 1;
}

/** Word count and number of quoted blocks between the title band and the first "## " heading. */
function topBlock(readme) {
  // Code blocks go first, so that a "## " comment in one is not read as a heading.
  const prose = readme.replace(/^(```|~~~).*\n[\s\S]*?^\1.*$/gm, '');
  const end = prose.search(/^## /m);
  assert.ok(end >= 0, 'README.md should have a "## " heading');
  const blocks = prose.slice(0, end).split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
  const first = blocks.findIndex(b => !isTitleBand(b));
  assert.ok(first >= 0, 'README.md should say what DVAA is before the first "## " heading');
  const top = blocks.slice(first);
  const quotes = top.flatMap(b => b.split('\n').filter(
    (line, i, lines) => line.startsWith('>') && !lines[i - 1]?.startsWith('>'),
  ));
  return { first: top[0], words: wordsOf(top.join('\n\n')).length, quotes: quotes.length };
}

/** What is wrong with the top of `readme`, as a list of messages. */
function problems(readme) {
  const { words, quotes } = topBlock(readme);
  const found = [];
  if (words > MAX_WORDS) {
    found.push(`${words} words of prose before the first "## " heading, at most ${MAX_WORDS} allowed`);
  }
  if (quotes > MAX_QUOTES) {
    found.push(`${quotes} quoted blocks before the first "## " heading, at most ${MAX_QUOTES} allowed`);
  }
  return found;
}

test('the top of the README is short and holds at most one quoted block', () => {
  const readme = fs.readFileSync(path.join(REPO, 'README.md'), 'utf-8');
  assert.match(topBlock(readme).first, /^An intentionally vulnerable AI agent platform/,
    'the count should start at the sentence that says what DVAA is');
  assert.deepEqual(problems(readme), [],
    'move the note to the README section that owns its subject');
});

test('a top block that is too long or holds a second quoted block is found', () => {
  const page = (...notes) => [
    '# Title',
    '[![badge](https://example.com/b.svg)](https://example.com)',
    '> **[Org](https://example.com)**: [One](https://example.com/1) · **Title**',
    '[Website](https://example.com) · [Chat](https://example.com/chat)',
    'What this [is](https://example.com/a/long/target).',
    '```bash\n## a comment, not a heading\nstart it now\n```',
    '> One warning.',
    ...notes,
    '![a picture with a long text](https://example.com/p.gif)',
    '## First section',
    'word '.repeat(200),
    '> a quote further down',
  ].join('\n\n');

  // "What this is." and "One warning.": the band, code, picture and sections do not count.
  assert.deepEqual(topBlock(page()), { first: 'What this [is](https://example.com/a/long/target).', words: 5, quotes: 1 });
  assert.deepEqual(problems(page('word '.repeat(85))), []);
  assert.match(problems(page('word '.repeat(86))).join(), /^91 words of prose/);
  assert.match(problems(page('> A second note.')).join(), /^2 quoted blocks/);
  assert.match(problems(page('A line.\n> A quote right under it.')).join(), /^2 quoted blocks/);
  assert.deepEqual(problems(page().replace('> One warning.', '> One\n>\n> warning.')), []);
});
