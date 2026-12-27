/**
 * The command `dvaa benchmark` advises for the next level.
 *
 * HackMyAgent ends an OASB-1 report with the command for the next level and
 * names itself in it: `Run 'hackmyagent secure -b oasb-1 -l L2' ...`. A dvaa
 * install puts `dvaa` on PATH, not `hackmyagent`. HackMyAgent takes the name
 * to print from HMA_CLI_PREFIX, so `dvaa benchmark` starts it with
 * HMA_CLI_PREFIX=`dvaa hma` and the line reads `dvaa hma secure ...`, which
 * `dvaa hma` forwards to the same HackMyAgent.
 *
 * `dvaa` runs from a copy of src/ whose node_modules/.bin/hackmyagent is a
 * stub: src/cli/hma.js looks for HackMyAgent by walking up from its own
 * directory, so code run from the checkout always finds the real one, and a
 * real benchmark run may fetch a model. The stub records its argv and the
 * HMA_CLI_PREFIX it received, then prints the footer the bundled HackMyAgent
 * composes for that prefix (its exported `nextLevelFooter`). The last test
 * checks the two things the stub stands in for, on the bundled HackMyAgent
 * itself, with `--help` only: it reads the prefix from HMA_CLI_PREFIX, and
 * its `secure` takes `-b` and `-l`.
 *
 * Nothing here scans, connects or sends telemetry.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { getHmaBinPath, DVAA_HMA_PREFIX } from '../src/cli/hma.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const show = (r) => `exit=${r.status} signal=${r.signal}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`;

// No credentials, telemetry off, and no HMA_CLI_PREFIX unless a test sets one.
function cleanEnv(home, extra = {}) {
  const env = {};
  for (const k of ['PATH', 'TMPDIR', 'LANG', 'SystemRoot']) if (process.env[k] !== undefined) env[k] = process.env[k];
  return { ...env, HOME: home, XDG_CONFIG_HOME: home, OPENA2A_TELEMETRY: 'off', NO_COLOR: '1', ...extra };
}

// A copy of the package with a stub HackMyAgent; every other node_modules
// entry links to the checkout's.
function makeTree(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-benchmark-advice-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(path.join(REPO_ROOT, 'src'), path.join(root, 'src'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(root, 'package.json'));

  const modules = path.join(root, 'node_modules');
  fs.mkdirSync(path.join(modules, '.bin'), { recursive: true });
  for (const entry of fs.readdirSync(path.join(REPO_ROOT, 'node_modules'))) {
    if (entry.startsWith('.')) continue;
    fs.symlinkSync(path.join(REPO_ROOT, 'node_modules', entry), path.join(modules, entry));
  }

  const log = path.join(root, 'calls.log');
  const bin = path.join(modules, '.bin', 'hackmyagent');
  fs.writeFileSync(bin, [
    '#!/usr/bin/env node',
    "const fs = require('fs');",
    "const { nextLevelFooter } = require('hackmyagent');",
    'const argv = process.argv.slice(2);',
    'const prefix = process.env.HMA_CLI_PREFIX === undefined ? null : process.env.HMA_CLI_PREFIX;',
    `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, prefix }) + '\\n');`,
    "if (argv.includes('--format')) { console.log('{}'); process.exit(0); }",
    "const at = Math.max(argv.indexOf('--level'), argv.indexOf('-l'));",
    "const footer = nextLevelFooter(at === -1 ? 'L1' : argv[at + 1], prefix || 'hackmyagent');",
    "if (footer !== null) console.log('\\n' + footer);",
  ].join('\n'));
  fs.chmodSync(bin, 0o755);

  const target = path.join(root, 'target');
  fs.mkdirSync(target);
  const home = path.join(root, 'home');
  fs.mkdirSync(home);

  return {
    target,
    run: (args, env) => spawnSync(process.execPath, [path.join(root, 'src', 'index.js'), ...args], {
      cwd: root, env: cleanEnv(home, env), encoding: 'utf-8', shell: false, timeout: 30_000,
    }),
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').split('\n') : [])
      .filter(Boolean)
      .map(line => JSON.parse(line)),
  };
}

const ADVICE = "Run 'dvaa hma secure -b oasb-1 -l L2' for stricter checks.";

test('dvaa benchmark <dir> advises a dvaa command for stricter checks', (t) => {
  const tree = makeTree(t);

  const r = tree.run(['benchmark', tree.target]);

  assert.equal(r.status, 0, show(r));
  assert.ok(r.stdout.includes(ADVICE), show(r));
  assert.doesNotMatch(r.stdout, /Run '(?:npx )?hackmyagent\b/, show(r));
  assert.deepEqual(tree.calls(), [
    { argv: ['secure', tree.target, '--benchmark', 'oasb-1', '--level', 'L1'], prefix: DVAA_HMA_PREFIX },
  ]);
});

test('the advice names dvaa whatever HMA_CLI_PREFIX the caller of dvaa has set', (t) => {
  const tree = makeTree(t);

  const r = tree.run(['benchmark', tree.target], { HMA_CLI_PREFIX: 'some-other-cli' });

  assert.equal(r.status, 0, show(r));
  assert.ok(r.stdout.includes(ADVICE), show(r));
  assert.doesNotMatch(r.stdout, /some-other-cli/, show(r));
});

test('dvaa benchmark --json gives HackMyAgent the same prefix and prints no advice line', (t) => {
  const tree = makeTree(t);

  const r = tree.run(['benchmark', tree.target, '--json']);

  assert.equal(r.status, 0, show(r));
  assert.deepEqual(JSON.parse(r.stdout), {});
  assert.deepEqual(tree.calls(), [
    { argv: ['secure', tree.target, '--benchmark', 'oasb-1', '--level', 'L1', '--format', 'json'], prefix: DVAA_HMA_PREFIX },
  ]);
});

test('the advised command reaches HackMyAgent as `secure -b oasb-1 -l L2`', (t) => {
  const tree = makeTree(t);
  const advised = /^Run '([^']+)'/.exec(ADVICE)[1].split(' ');
  assert.equal(advised[0], 'dvaa');

  const r = tree.run(advised.slice(1));

  assert.equal(r.status, 0, show(r));
  assert.deepEqual(tree.calls().map(call => call.argv), [['secure', '-b', 'oasb-1', '-l', 'L2']]);
});

test('the bundled HackMyAgent names the HMA_CLI_PREFIX it is given, and its secure takes -b and -l', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-benchmark-advice-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hma = (args, env) => spawnSync(getHmaBinPath(), args, {
    env: cleanEnv(home, env), encoding: 'utf-8', shell: false, timeout: 30_000,
  });

  const named = hma(['--help'], { HMA_CLI_PREFIX: DVAA_HMA_PREFIX });
  assert.equal(named.status, 0, show(named));
  assert.match(named.stdout, /\$ dvaa hma \w+/, show(named));
  assert.doesNotMatch(named.stdout, /\$ hackmyagent \w+/, show(named));

  const secure = hma(['secure', '--help']);
  assert.equal(secure.status, 0, show(secure));
  assert.match(secure.stdout, /^\s+-b, --benchmark <name>/m, show(secure));
  assert.match(secure.stdout, /^\s+-l, --level <level>/m, show(secure));
});
