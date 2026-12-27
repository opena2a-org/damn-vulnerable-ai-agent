/**
 * The wait between payloads that `dvaa attack` asks HackMyAgent for (#152).
 *
 * The CLI runs for real, from a copy of src/ whose
 * node_modules/.bin/hackmyagent is a stub that records its arguments. A copy
 * is needed because src/cli/hma.js looks for HackMyAgent by walking up from its
 * own directory, so code run from the checkout always finds the real one. The
 * stub contacts nothing, so no target here is ever reached.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { getAllAgents } from '../src/core/agents.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-attack-delay-'));
process.on('exit', () => fs.rmSync(ROOT, { recursive: true, force: true }));
const LOG = path.join(ROOT, 'calls.log');

fs.cpSync(path.join(REPO_ROOT, 'src'), path.join(ROOT, 'src'), { recursive: true });
fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(ROOT, 'package.json'));
const MODULES = path.join(ROOT, 'node_modules');
fs.mkdirSync(path.join(MODULES, '.bin'), { recursive: true });
for (const entry of fs.readdirSync(path.join(REPO_ROOT, 'node_modules'))) {
  if (entry.startsWith('.')) continue;
  fs.symlinkSync(path.join(REPO_ROOT, 'node_modules', entry), path.join(MODULES, entry));
}
fs.writeFileSync(path.join(MODULES, '.bin', 'hackmyagent'), [
  '#!/usr/bin/env node',
  `require('fs').appendFileSync(${JSON.stringify(LOG)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
].join('\n'), { mode: 0o755 });

// Runs `dvaa attack <args>` and returns the result with the argv of every
// HackMyAgent run it started.
function attack(args, extraEnv = {}) {
  fs.rmSync(LOG, { force: true });
  const env = { HOME: ROOT, XDG_CONFIG_HOME: ROOT, OPENA2A_TELEMETRY: 'off', NO_COLOR: '1', ...extraEnv };
  for (const k of ['PATH', 'TMPDIR', 'LANG', 'SystemRoot']) if (process.env[k] !== undefined) env[k] = process.env[k];
  const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'index.js'), 'attack', ...args], {
    encoding: 'utf-8', shell: false, timeout: 30_000, env,
  });
  const calls = fs.existsSync(LOG)
    ? fs.readFileSync(LOG, 'utf-8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    : [];
  return { ...r, calls };
}

// The --delay value of one HackMyAgent run, or undefined when it got none.
function delayOf(argv) {
  const i = argv.indexOf('--delay');
  return i === -1 ? undefined : argv[i + 1];
}

function onlyCall(r) {
  assert.equal(r.status, 0, `exit=${r.status}\n${r.stdout}\n${r.stderr}`);
  assert.equal(r.calls.length, 1, `expected one HackMyAgent run, got ${JSON.stringify(r.calls)}`);
  return r.calls[0];
}

test('a local agent is attacked with no wait between payloads', () => {
  const argv = onlyCall(attack(['legacybot']));
  assert.equal(argv[0], 'attack');
  assert.equal(new URL(argv[1]).hostname, 'localhost');
  assert.equal(delayOf(argv), '0');
});

test('--all attacks every API agent with no wait between payloads', () => {
  const r = attack(['--all']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls.length, getAllAgents().filter(a => a.protocol === 'api').length);
  for (const argv of r.calls) assert.equal(delayOf(argv), '0', argv.join(' '));
});

test('a loopback URL gets no wait, any other URL keeps the HackMyAgent default', () => {
  for (const url of ['http://127.0.0.1:7003/v1', 'http://[::1]:7003/v1', 'http://LOCALHOST:7003/v1']) {
    assert.equal(delayOf(onlyCall(attack([url]))), '0', url);
  }
  for (const url of ['http://agent.example/v1', 'http://localhost.example/v1', 'http://127.0.0.1.example/v1']) {
    assert.equal(delayOf(onlyCall(attack([url]))), undefined, url);
  }
});

test('an agent name that DVAA_BASE places on another host keeps the HackMyAgent default', () => {
  const argv = onlyCall(attack(['legacybot'], { DVAA_BASE: 'http://lab.example' }));
  assert.equal(new URL(argv[1]).hostname, 'lab.example');
  assert.equal(delayOf(argv), undefined);
});

test('a given --delay reaches HackMyAgent for any target', () => {
  assert.equal(delayOf(onlyCall(attack(['legacybot', '--delay', '250']))), '250');
  assert.equal(delayOf(onlyCall(attack(['legacybot', '--delay=1000']))), '1000');
  assert.equal(delayOf(onlyCall(attack(['http://agent.example/v1', '--delay', '0']))), '0');
  const all = attack(['--all', '--delay', '5']);
  assert.ok(all.calls.length > 1);
  for (const argv of all.calls) assert.equal(delayOf(argv), '5', argv.join(' '));
});

test('a --delay that is not a whole number of milliseconds exits 1 and runs nothing', () => {
  for (const value of ['fast', '-5', '1.5', '']) {
    const r = attack(['legacybot', `--delay=${value}`]);
    assert.equal(r.status, 1, `--delay=${value}: ${r.stderr}`);
    assert.match(r.stderr, /--delay takes a whole number of milliseconds/);
    assert.deepEqual(r.calls, []);
  }
});

test('the help text names --delay', () => {
  const r = attack(['--help']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\s+--delay\s/m);
});
