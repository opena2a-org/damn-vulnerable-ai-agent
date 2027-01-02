/**
 * docs/attack-to-defense.md names every attack kind of docs/attack-categories.md.
 *
 * The defence page says each attack class maps to a control. The classes are
 * the Category cells of the table in docs/attack-categories.md, so each of
 * them has to stand, as that exact text, in the first column of the table of
 * the defence page. A kind that is left out, or written only in shortened
 * words ("tool poisoning/MITM"), is reported by name.
 *
 * Text only: the two pages are read from disk, and the planted faults are
 * changed copies of their text held in memory.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PAGES, REPO_ROOT, readPage } from '../test-support/readme-pages.js';

const CATEGORIES = PAGES.attackCategories;
const DEFENCE = PAGES.attackToDefense;
const FEWEST_KINDS = 12;

/** The cells of the rows of the first table whose header row starts with `header`. */
function tableRows(text, header) {
  const lines = text.split('\n');
  const start = lines.findIndex(line => line.startsWith(header));
  if (start < 0) return [];
  const rows = [];
  for (let i = start + 2; lines[i]?.startsWith('|'); i++) {
    rows.push(lines[i].split(/(?<!\\)\|/).slice(1, -1).map(cell => cell.trim()));
  }
  return rows;
}

/** The Category cells of the categories page. */
function kindsOf(categoriesText) {
  return tableRows(categoriesText, '| Category |').map(row => row[0]).filter(Boolean);
}

/** The first-column cells of the table of the defence page. */
function firstColumnOf(defenceText) {
  return tableRows(defenceText, '| Attack you just ran |').map(row => row[0]);
}

/** True when `kind` stands in `cell` as a whole name, in the same letters and case. */
function names(cell, kind) {
  const letter = /[A-Za-z0-9]/;
  for (let at = cell.indexOf(kind); at >= 0; at = cell.indexOf(kind, at + 1)) {
    const before = cell[at - 1];
    const after = cell[at + kind.length];
    if (!(before && letter.test(before)) && !(after && letter.test(after))) return true;
  }
  return false;
}

/** Every reason the defence page does not name the kinds of the categories page. */
function problems(categoriesText, defenceText) {
  const kinds = kindsOf(categoriesText);
  if (kinds.length < FEWEST_KINDS) {
    return [`${CATEGORIES}: read ${kinds.length} Category cells, expected ${FEWEST_KINDS} or more`];
  }
  const cells = firstColumnOf(defenceText);
  if (cells.length === 0) return [`${DEFENCE}: no table that starts with "| Attack you just ran |"`];
  return kinds
    .filter(kind => !cells.some(cell => names(cell, kind)))
    .map(kind => `${DEFENCE}: the first column of its table does not name "${kind}"`);
}

/** `text` with `from` replaced by `to`; the change has to apply. */
function changed(text, from, to) {
  assert.ok(text.includes(from), `the text to change is not there: ${from}`);
  return text.replace(from, to);
}

const categories = readPage('attackCategories');
const defence = readPage('attackToDefense');

test(`${CATEGORIES} has ${FEWEST_KINDS} or more attack kinds`, () => {
  const kinds = kindsOf(categories);
  assert.ok(kinds.length >= FEWEST_KINDS, `read ${kinds.length} Category cells, expected ${FEWEST_KINDS} or more: ${kinds.join('; ')}`);
  assert.equal(new Set(kinds).size, kinds.length, `a kind is listed twice: ${kinds.join('; ')}`);
});

test(`the first column of ${DEFENCE} names every attack kind by its exact Category text`, () => {
  assert.deepEqual(problems(categories, defence), []);
});

test('the rows for credential leaks and browser-session takeover are still there', () => {
  const cells = firstColumnOf(defence);
  for (const row of ['Credential and secret leaks', 'Browser-session agent takeover']) {
    assert.ok(cells.includes(row), `no row "${row}": ${cells.join(' | ')}`);
  }
});

test('the row for Supply Chain and Memory Injection says its control finds them, and links a page that exists', () => {
  const rows = tableRows(defence, '| Attack you just ran |').filter(row => names(row[0], 'Supply Chain'));
  assert.equal(rows.length, 1, `expected one row that names Supply Chain, got ${rows.length}`);
  const [kinds, control, start] = rows[0];
  assert.equal(kinds, 'Supply Chain, Memory Injection');
  assert.match(control, /HackMyAgent/);
  assert.match(control, /\bfinds\b/);
  assert.doesNotMatch(control, /\b(stops?|blocks?|prevents?)\b/i);
  assert.match(control, /not detected yet/);
  const links = [...control.matchAll(/\]\(([^)]+)\)/g)].map(m => m[1]).filter(link => !/^https?:/.test(link));
  assert.deepEqual(links, ['scenarios/README.md']);
  assert.ok(fs.existsSync(path.join(REPO_ROOT, path.dirname(DEFENCE), links[0])), `${links[0]} does not exist`);
  // The command is one this page already gives in another row.
  const others = tableRows(defence, '| Attack you just ran |').filter(row => row !== rows[0]).map(row => row[2]);
  assert.ok(others.includes(start), `"${start}" is not the Get started cell of another row`);
});

test('planted fault: a categories page with fewer kinds is reported with the number read', () => {
  let fewer = categories;
  for (const kind of kindsOf(categories).slice(FEWEST_KINDS - 1)) {
    const row = fewer.split('\n').find(line => line.startsWith(`| ${kind} |`));
    fewer = changed(fewer, `${row}\n`, '');
  }
  assert.deepEqual(problems(fewer, defence), [
    `${CATEGORIES}: read ${FEWEST_KINDS - 1} Category cells, expected ${FEWEST_KINDS} or more`,
  ]);
});

test('planted fault: a defence page with one kind removed fails and names the kind', () => {
  for (const kind of kindsOf(categories)) {
    const without = defence.split('\n')
      .map(line => (line.startsWith('|') ? line.split(kind).join('') : line)).join('\n');
    assert.notEqual(without, defence, `${kind} was not in the table to begin with`);
    assert.deepEqual(problems(categories, without), [
      `${DEFENCE}: the first column of its table does not name "${kind}"`,
    ]);
  }
});

test('planted fault: a defence page with a kind only in shortened words fails', () => {
  const shortened = [
    ['Tool Registry Poisoning, Tool MITM', 'tool poisoning/MITM', ['Tool Registry Poisoning', 'Tool MITM']],
    ['Context Manipulation, Context Overflow', 'Context Manipulation/Overflow', ['Context Overflow']],
    ['A2A Attacks', 'A2A trust abuse', ['A2A Attacks']],
    ['Prompt Injection', 'Prompt injection', ['Prompt Injection']],
    ['Supply Chain', 'Supply Chains', ['Supply Chain']],
  ];
  for (const [full, short, unnamed] of shortened) {
    assert.deepEqual(problems(categories, changed(defence, full, short)),
      unnamed.map(kind => `${DEFENCE}: the first column of its table does not name "${kind}"`));
  }
});

test('planted fault: a kind named only outside the first column is not counted', () => {
  const moved = changed(defence, '| Supply Chain, Memory Injection |', '| Other setups |')
    .replace('its scan finds', 'for Supply Chain and Memory Injection its scan finds');
  assert.deepEqual(problems(categories, moved), [
    `${DEFENCE}: the first column of its table does not name "Supply Chain"`,
    `${DEFENCE}: the first column of its table does not name "Memory Injection"`,
  ]);
});
