/**
 * The commands in the scanner's hints work when pasted into a shell.
 *
 * When an expected check does not fire, runScan() returns a hint, and
 * `dvaa scan` prints it. A hint may hold a command in backticks. Check IDs
 * contain hyphens, so a jq filter has to quote them: jq reads
 * `.checks.CONFIG-004` as a subtraction and exits 5.
 *
 * The hints are collected for every check ID a shipped scenario expects, from
 * both outcomes the scanner tells apart (no check of the family ran, another
 * check of the family ran). HackMyAgent and `npx` are local stubs, so nothing
 * is downloaded and no connection is made.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runScan } from '../src/dashboard/scanner.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCENARIOS = path.join(REPO_ROOT, 'scenarios');

const CHECK_IDS = [...new Set(fs.readdirSync(SCENARIOS)
  .map(name => path.join(SCENARIOS, name, 'expected-checks.json'))
  .filter(file => fs.existsSync(file))
  .flatMap(file => JSON.parse(fs.readFileSync(file, 'utf-8'))))].sort();

const hasJq = spawnSync('jq', ['--version']).status === 0;
// A machine without jq skips the jq run. CI does not: there it fails instead.
const skipJq = hasJq || process.env.CI ? false : 'jq is not installed';

function writeExecutable(file, lines) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join('\n'));
  fs.chmodSync(file, 0o755);
}

// Every hint for CHECK_IDS when a scan reports the given findings.
async function hintsFor(t, findings) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-scan-hints-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // Stub layout mirrors a real install: <root>/node_modules/.bin/hackmyagent.
  const hmaBin = path.join(root, 'node_modules', '.bin', 'hackmyagent');
  writeExecutable(hmaBin, [
    '#!/usr/bin/env node',
    'const argv = process.argv.slice(2);',
    "if (argv.includes('--version')) { console.log('hackmyagent 0.0.0'); process.exit(0); }",
    "if (argv[0] === 'check-metadata') { console.log('{\"checks\":{}}'); process.exit(0); }",
    `console.log(${JSON.stringify(JSON.stringify({ findings }))});`,
  ]);
  const pkgRoot = path.join(root, 'pkg');
  fs.mkdirSync(path.join(pkgRoot, 'scenarios', 'stub', 'vulnerable'), { recursive: true });

  const result = await runScan({ pkgRoot, name: 'stub', expected: CHECK_IDS, hmaBin });
  assert.deepEqual(result.missing, CHECK_IDS, 'no expected check fires, so each one gets a hint');
  return result.expectedDetail.map(d => ({ checkId: d.checkId, hint: d.diagnostic }));
}

// Every command in backticks, over both hint outcomes.
async function hintCommands(t) {
  const families = [...new Set(CHECK_IDS.map(id => id.split('-')[0]))];
  const siblings = families.map(family => ({ checkId: `${family}-STUB`, passed: true }));
  const familyAbsent = await hintsFor(t, []);
  const familyRan = await hintsFor(t, siblings);
  for (const { checkId, hint } of familyRan) {
    assert.match(hint, /other .* check\(s\) ran/, `${checkId} gets the hint for a family that ran`);
  }
  return [...familyAbsent, ...familyRan].flatMap(({ checkId, hint }) =>
    [...hint.matchAll(/`([^`]+)`/g)].map(match => ({ checkId, command: match[1] })));
}

test('every jq hint quotes the check id', async (t) => {
  const jqCommands = (await hintCommands(t)).filter(({ command }) => /\bjq\b/.test(command));
  assert.ok(CHECK_IDS.length > 0, 'the shipped scenarios expect at least one check');
  assert.deepEqual(jqCommands.map(c => c.checkId), CHECK_IDS, 'one jq hint per expected check');
  for (const { checkId, command } of jqCommands) {
    assert.ok(command.endsWith(`| jq '.checks."${checkId}"'`), `check id is not quoted: ${command}`);
  }
});

test('every hint command exits 0 against a sample document and selects its check', { skip: skipJq }, async (t) => {
  assert.ok(hasJq, 'jq is required in CI');
  const commands = await hintCommands(t);
  assert.ok(commands.length >= CHECK_IDS.length, 'the hints hold commands to run');

  // `npx hackmyagent check-metadata` prints the sample document; any other npx
  // call fails.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-hint-npx-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sample = path.join(root, 'sample.json');
  fs.writeFileSync(sample, JSON.stringify({
    checks: Object.fromEntries(CHECK_IDS.map(id => [id, { checkId: id, name: `Sample ${id}` }])),
  }));
  const binDir = path.join(root, 'bin');
  writeExecutable(path.join(binDir, 'npx'), [
    '#!/bin/sh',
    `[ "$*" = "hackmyagent check-metadata" ] || { echo "unexpected npx call: $*" >&2; exit 1; }`,
    `cat '${sample}'`,
  ]);
  const env = { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH}` };

  for (const { checkId, command } of commands) {
    const run = spawnSync('sh', ['-c', command], { env, encoding: 'utf-8' });
    assert.equal(run.status, 0, `exit ${run.status} from: ${command}\n${run.stderr}`);
    assert.equal(JSON.parse(run.stdout)?.checkId, checkId, `wrong selection from: ${command}`);
  }
});
