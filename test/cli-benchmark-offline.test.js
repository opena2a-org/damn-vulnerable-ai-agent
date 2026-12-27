/**
 * `dvaa benchmark` with --offline: static checks only, and a line that says so.
 *
 * The bundled HackMyAgent's default scan adds a semantic pass, and that pass
 * downloads a classifier model from huggingface.co when the model is not
 * cached. With --offline, before or after the command word, `dvaa benchmark`
 * gives HackMyAgent --static-only, which leaves the pass out, and prints one
 * line naming the flag: on stdout before the report, on stderr with --json.
 * Without --offline the arguments are the ones they were.
 *
 * Two kinds of run:
 *
 *   - against a stub. `dvaa` runs from a copy of src/ whose
 *     node_modules/.bin/hackmyagent records its argv and the
 *     OPENA2A_TELEMETRY it received, the way
 *     test/cli-benchmark-advice.test.js does. These runs fix the arguments
 *     and where the line goes.
 *   - against the bundled HackMyAgent, with --offline only, so every such
 *     run is one that must contact nothing. It scans a temporary directory
 *     holding one package.json. The whole process tree loads
 *     test-support/refuse-outside-connections.cjs, which refuses a lookup or
 *     a connection that is not loopback before anything is sent and writes
 *     the host to a log. The test reads the log: it must be empty.
 *
 * Every run has an empty HOME, telemetry off, and a PATH that holds `node`
 * and nothing else. No test here starts HackMyAgent's default scan. The first
 * test shows that the guard records an attempt on huggingface.co, with a
 * one-line script; that attempt is refused like any other.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { DVAA_HMA_PREFIX, getHmaBinPath } from '../src/cli/hma.js';
import { OFFLINE_NOTICE, OFFLINE_SCANNER_FLAG } from '../src/cli/commands/benchmark.js';
import { renderRootHelp } from '../src/cli/entry.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUARD = path.join(REPO_ROOT, 'test-support', 'refuse-outside-connections.cjs');

const show = (r) => `exit=${r.status} signal=${r.signal}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`;

// A directory for one test: an empty home, a target to scan, a bin/ that
// holds only `node`, and the log the guard writes to.
function makeSandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-benchmark-offline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['home', 'target', 'bin']) fs.mkdirSync(path.join(root, dir));
  fs.writeFileSync(path.join(root, 'target', 'package.json'), '{ "name": "benchmark-offline-target", "version": "0.0.0" }\n');
  fs.symlinkSync(process.execPath, path.join(root, 'bin', 'node'));

  const outsideLog = path.join(root, 'outside.log');
  const env = {
    PATH: path.join(root, 'bin'),
    HOME: path.join(root, 'home'),
    XDG_CONFIG_HOME: path.join(root, 'home'),
    OPENA2A_TELEMETRY: 'off',
    NO_COLOR: '1',
    NODE_OPTIONS: `--require "${GUARD.replace(/[\\"]/g, '\\$&')}"`,
    DVAA_TEST_OUTSIDE_LOG: outsideLog,
  };
  for (const name of ['TMPDIR', 'LANG', 'SystemRoot']) if (process.env[name] !== undefined) env[name] = process.env[name];

  return {
    root,
    target: path.join(root, 'target'),
    node: (args) => spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf-8', shell: false, timeout: 60_000 }),
    outside: () => (fs.existsSync(outsideLog) ? fs.readFileSync(outsideLog, 'utf-8').split('\n').filter(Boolean) : []),
  };
}

// The sandbox plus a copy of the package whose HackMyAgent is a stub. Every
// other node_modules entry links to the checkout's.
function makeStubTree(t) {
  const sandbox = makeSandbox(t);
  const pkg = path.join(sandbox.root, 'pkg');
  fs.cpSync(path.join(REPO_ROOT, 'src'), path.join(pkg, 'src'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(pkg, 'package.json'));

  const modules = path.join(pkg, 'node_modules');
  fs.mkdirSync(path.join(modules, '.bin'), { recursive: true });
  for (const entry of fs.readdirSync(path.join(REPO_ROOT, 'node_modules'))) {
    if (entry.startsWith('.')) continue;
    fs.symlinkSync(path.join(REPO_ROOT, 'node_modules', entry), path.join(modules, entry));
  }

  const log = path.join(sandbox.root, 'calls.log');
  const bin = path.join(modules, '.bin', 'hackmyagent');
  fs.writeFileSync(bin, [
    '#!/usr/bin/env node',
    "const fs = require('fs');",
    'const argv = process.argv.slice(2);',
    'const telemetry = process.env.OPENA2A_TELEMETRY === undefined ? null : process.env.OPENA2A_TELEMETRY;',
    'const prefix = process.env.HMA_CLI_PREFIX === undefined ? null : process.env.HMA_CLI_PREFIX;',
    `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, telemetry, prefix }) + '\\n');`,
    "console.log(argv.includes('--format') ? '{\"stub\":true}' : 'STUB REPORT');",
  ].join('\n'));
  fs.chmodSync(bin, 0o755);

  return {
    ...sandbox,
    dvaa: (args) => sandbox.node([path.join(pkg, 'src', 'index.js'), ...args]),
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').split('\n') : [])
      .filter(Boolean)
      .map(line => JSON.parse(line)),
  };
}

const benchmarkArgv = (target, ...extra) => ['secure', target, '--benchmark', 'oasb-1', '--level', 'L1', ...extra];

test('the guard refuses a connection to huggingface.co and records the host', (t) => {
  const sandbox = makeSandbox(t);

  const r = sandbox.node(['-e', [
    "require('node:https').get('https://huggingface.co/')",
    "  .on('error', (err) => { console.log(err.message); })",
    "  .on('response', () => { console.log('answered'); });",
  ].join('\n')]);

  assert.equal(r.status, 0, show(r));
  assert.equal(r.stdout.trim(), 'test: no connection of huggingface.co', show(r));
  assert.deepEqual(sandbox.outside(), ['connection huggingface.co']);
});

test('the line names --offline, --static-only and huggingface.co', () => {
  assert.equal(OFFLINE_SCANNER_FLAG, '--static-only');
  assert.match(OFFLINE_NOTICE, /--offline/);
  assert.ok(OFFLINE_NOTICE.includes(OFFLINE_SCANNER_FLAG), OFFLINE_NOTICE);
  assert.match(OFFLINE_NOTICE, /huggingface\.co/);
  assert.doesNotMatch(OFFLINE_NOTICE, /\n/);
});

for (const [label, args] of [
  ['dvaa --offline benchmark <dir>', (target) => ['--offline', 'benchmark', target]],
  ['dvaa benchmark <dir> --offline', (target) => ['benchmark', target, '--offline']],
  ['dvaa benchmark --offline <dir>', (target) => ['benchmark', '--offline', target]],
]) {
  test(`${label} gives HackMyAgent --static-only and says so before the report`, (t) => {
    const tree = makeStubTree(t);

    const r = tree.dvaa(args(tree.target));

    assert.equal(r.status, 0, show(r));
    assert.deepEqual(tree.calls(), [
      { argv: benchmarkArgv(tree.target, '--static-only'), telemetry: 'off', prefix: DVAA_HMA_PREFIX },
    ]);
    assert.equal(r.stdout, `${OFFLINE_NOTICE}\nSTUB REPORT\n`, show(r));
    assert.deepEqual(tree.outside(), []);
  });
}

test('dvaa --offline benchmark --level L2 keeps the level and adds --static-only once', (t) => {
  const tree = makeStubTree(t);

  const r = tree.dvaa(['--offline', 'benchmark', tree.target, '--level', 'l2', '--offline']);

  assert.equal(r.status, 0, show(r));
  assert.deepEqual(tree.calls().map(call => call.argv), [
    ['secure', tree.target, '--benchmark', 'oasb-1', '--level', 'L2', '--static-only'],
  ]);
  assert.equal(r.stdout.split(OFFLINE_NOTICE).length - 1, 1, show(r));
});

for (const [label, args] of [
  ['dvaa --offline benchmark <dir> --json', (target) => ['--offline', 'benchmark', target, '--json']],
  ['dvaa benchmark <dir> --json --offline', (target) => ['benchmark', target, '--json', '--offline']],
]) {
  test(`${label} keeps stdout one JSON document and says so on stderr`, (t) => {
    const tree = makeStubTree(t);

    const r = tree.dvaa(args(tree.target));

    assert.equal(r.status, 0, show(r));
    assert.deepEqual(tree.calls().map(call => call.argv), [
      benchmarkArgv(tree.target, '--format', 'json', '--static-only'),
    ]);
    assert.deepEqual(JSON.parse(r.stdout), { stub: true }, show(r));
    assert.ok(r.stderr.includes(OFFLINE_NOTICE), show(r));
  });
}

test('dvaa benchmark <dir> without --offline gives HackMyAgent the arguments it gave before', (t) => {
  const tree = makeStubTree(t);

  const text = tree.dvaa(['benchmark', tree.target]);
  const json = tree.dvaa(['benchmark', tree.target, '--json']);

  assert.equal(text.status, 0, show(text));
  assert.equal(json.status, 0, show(json));
  assert.deepEqual(tree.calls().map(call => call.argv), [
    benchmarkArgv(tree.target),
    benchmarkArgv(tree.target, '--format', 'json'),
  ]);
  assert.equal(text.stdout, 'STUB REPORT\n', show(text));
  for (const r of [text, json]) {
    assert.ok(!r.stdout.includes(OFFLINE_NOTICE) && !r.stderr.includes(OFFLINE_NOTICE), show(r));
  }
});

test('dvaa --offline benchmark with an invalid level starts nothing', (t) => {
  const tree = makeStubTree(t);

  const r = tree.dvaa(['--offline', 'benchmark', tree.target, '--level', 'L9']);

  assert.equal(r.status, 1, show(r));
  assert.match(r.stderr, /Invalid level "L9"/, show(r));
  assert.deepEqual(tree.calls(), []);
  assert.ok(!r.stdout.includes(OFFLINE_NOTICE), show(r));
});

test('the help of dvaa and of dvaa benchmark say what --offline does to benchmark', (t) => {
  const tree = makeStubTree(t);

  const usage = tree.dvaa(['benchmark', '--help']);
  assert.equal(usage.status, 0, show(usage));
  assert.match(usage.stdout, /^\s+--offline\s+Static checks only: HackMyAgent gets --static-only/m, show(usage));
  assert.match(usage.stdout, /huggingface\.co/, show(usage));
  assert.deepEqual(tree.calls(), []);

  const root = renderRootHelp([]);
  assert.match(root, /benchmark then also runs\s+static checks only and downloads no model from huggingface\.co\./);
  assert.match(root, /Other commands connect as they do without the flag\./);
});

test('the bundled HackMyAgent takes --static-only on secure', (t) => {
  const sandbox = makeSandbox(t);

  const r = sandbox.node([getHmaBinPath(), 'secure', '--help']);

  assert.equal(r.status, 0, show(r));
  assert.match(r.stdout, /^\s+--static-only\s/m, show(r));
  assert.deepEqual(sandbox.outside(), []);
});

for (const [label, args] of [
  ['dvaa --offline benchmark <dir>', (target) => ['--offline', 'benchmark', target]],
  ['dvaa benchmark <dir> --offline', (target) => ['benchmark', target, '--offline']],
]) {
  test(`${label} with the bundled HackMyAgent prints the report and tries no outside host`, (t) => {
    const sandbox = makeSandbox(t);

    const r = sandbox.node([path.join(REPO_ROOT, 'src', 'index.js'), ...args(sandbox.target)]);

    // HackMyAgent exits 1 for a rating that does not pass; either way it ran.
    assert.ok(r.status === 0 || r.status === 1, show(r));
    assert.ok(r.stdout.startsWith(`${OFFLINE_NOTICE}\n`), show(r));
    assert.match(r.stdout, /OASB-1: Open Agent Security Benchmark/, show(r));
    assert.match(r.stdout, /^Compliance: /m, show(r));
    assert.doesNotMatch(r.stderr, /Downloading security analysis model/, show(r));
    assert.deepEqual(sandbox.outside(), []);
    // No model directory holds a file: nothing was fetched into the empty home.
    const models = path.join(sandbox.root, 'home', '.nanomind', 'models');
    assert.deepEqual(fs.existsSync(models) ? fs.readdirSync(models) : [], []);
  });
}

test('dvaa --offline benchmark <dir> --json with the bundled HackMyAgent prints one JSON document', (t) => {
  const sandbox = makeSandbox(t);

  const r = sandbox.node([path.join(REPO_ROOT, 'src', 'index.js'), '--offline', 'benchmark', sandbox.target, '--json']);

  assert.ok(r.status === 0 || r.status === 1, show(r));
  const report = JSON.parse(r.stdout);
  assert.equal(typeof report.rating, 'string', show(r));
  assert.ok(r.stderr.includes(OFFLINE_NOTICE), show(r));
  assert.deepEqual(sandbox.outside(), []);
});
