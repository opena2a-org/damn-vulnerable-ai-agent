/**
 * Where `dvaa attack` is documented (#152).
 *
 * The CLI table in docs/cli.md keeps one short row for the command and a link;
 * the options and the pacing of payloads are written in docs/attack.md. These
 * tests hold the row to the size it had before `--delay` existed, and hold the
 * page to what `dvaa attack --help` prints. The help text is printed before
 * any agent or HackMyAgent is looked for, so nothing is contacted.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = 'docs/attack.md';
const TABLE = 'docs/cli.md';
// The page as the row links it: the two files are in the same directory.
const PAGE_FROM_TABLE = path.relative(path.dirname(TABLE), PAGE);

// The row before `--delay` was added: 21 words, 154 characters.
const ROW_WORDS_BEFORE = 21;
const ROW_LENGTH_BEFORE = 154;

function attackRow() {
  const rows = fs.readFileSync(path.join(REPO, TABLE), 'utf-8')
    .split('\n').filter(line => line.startsWith('| `dvaa attack '));
  assert.equal(rows.length, 1, `expected one dvaa attack row in ${TABLE}, got ${rows.length}`);
  return rows[0];
}

test('the docs/cli.md row for dvaa attack is no longer than it was before --delay', () => {
  const row = attackRow();
  const words = row.split(/\s+/).filter(Boolean).length;
  assert.ok(words <= ROW_WORDS_BEFORE, `${words} words, was ${ROW_WORDS_BEFORE}: ${row}`);
  assert.ok(row.length <= ROW_LENGTH_BEFORE, `${row.length} characters, was ${ROW_LENGTH_BEFORE}: ${row}`);
});

test('the docs/cli.md row links docs/attack.md and leaves the pacing to that page', () => {
  const row = attackRow();
  const links = [...row.matchAll(/\]\(([^)]+)\)/g)].map(m => m[1]);
  assert.deepEqual(links, [PAGE_FROM_TABLE]);
  assert.ok(fs.existsSync(path.join(REPO, PAGE)), `${PAGE} does not exist`);
  assert.match(row, /--delay <ms>/);
  assert.doesNotMatch(row, /pacing|payload|this machine|default/i);
});

test('docs/attack.md names every option of dvaa attack --help and the pacing rules', () => {
  const page = fs.readFileSync(path.join(REPO, PAGE), 'utf-8');
  const env = { OPENA2A_TELEMETRY: 'off', NO_COLOR: '1' };
  for (const k of ['PATH', 'TMPDIR', 'SystemRoot']) if (process.env[k] !== undefined) env[k] = process.env[k];
  const help = spawnSync(process.execPath, [path.join(REPO, 'src', 'index.js'), 'attack', '--help'], {
    encoding: 'utf-8', shell: false, timeout: 30_000, env,
  });
  assert.equal(help.status, 0, help.stderr);
  const options = [...help.stdout.matchAll(/^\s+(--[a-z-]+)\s/gm)].map(m => m[1]);
  assert.ok(options.includes('--delay'), `the help text lists ${options.join(' ')}`);
  for (const option of options) assert.ok(page.includes(`\`${option}`), `${PAGE} does not name ${option}`);

  const pacing = page.slice(page.indexOf('## Pacing'));
  assert.ok(page.includes('## Pacing'), `${PAGE} has no Pacing section`);
  assert.match(pacing, /`--delay 0`/);
  assert.match(pacing, /1000 ms/);
  assert.match(pacing, /`localhost`.*`127\.0\.0\.0\/8`.*`\[::1\]`/);
  assert.match(pacing, /`DVAA_BASE`/);
  assert.match(pacing, /exits 1/);
});
