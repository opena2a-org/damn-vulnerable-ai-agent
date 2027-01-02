/**
 * The start file of the `dvaa` command and the Node.js it needs.
 *
 * package.json asks for a Node.js in `engines.node`. npm only warns about an
 * older one, and src/index.js loads every file of the lab with static imports
 * before its first line runs, so an older Node.js used to fail inside a
 * loaded file with a raw error. bin/dvaa.js is the `bin` entry now: it
 * compares the versions first, and an older Node.js gets one line on stderr
 * and exit code 1.
 *
 * The runs below start bin/dvaa.js with a preload that reports another
 * version than the real one (test/fixtures/stand-in-node-version.mjs). They
 * open no connection: the refused runs load nothing of the lab, and the one
 * accepted run is `--version` with telemetry off.
 */

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isTooOld, neededFromPackage, neededVersion, parseVersion, tooOldLine } from '../bin/dvaa.js';
import { PAGES } from '../test-support/readme-pages.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const START = path.join(REPO, 'bin', 'dvaa.js');
const STAND_IN = pathToFileURL(path.join(REPO, 'test', 'fixtures', 'stand-in-node-version.mjs')).href;
const PKG = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf-8'));

// Read here with its own pattern, not with the start file's functions, so the
// expected line does not come from the code it is compared with.
const NEEDED_MAJOR = /^>=(\d+)\.0\.0$/.exec(PKG.engines.node)[1];

function cleanEnv(extra = {}) {
  const env = {};
  for (const k of ['PATH', 'TMPDIR', 'LANG', 'SystemRoot']) if (process.env[k] !== undefined) env[k] = process.env[k];
  return { ...env, OPENA2A_TELEMETRY: 'off', NO_COLOR: '1', ...extra };
}

/** Runs a start file as if on Node.js `version`. */
function startAs(version, { file = START, args = [] } = {}) {
  return spawnSync(process.execPath, ['--import', STAND_IN, file, ...args], {
    encoding: 'utf-8', shell: false, timeout: 30_000, env: cleanEnv({ STAND_IN_NODE_VERSION: version }),
  });
}

test('a version below the needed one is too old', () => {
  assert.strictEqual(isTooOld('23.11.1', [24, 0, 0]), true);
  assert.strictEqual(isTooOld('18.20.4', [24, 0, 0]), true);
  assert.strictEqual(isTooOld('9.11.2', [24, 0, 0]), true, 'compared as numbers, not as text');
  assert.strictEqual(isTooOld('24.2.9', [24, 3, 0]), true);
  assert.strictEqual(isTooOld('24.3.0', [24, 3, 1]), true);
});

test('the needed version itself is not too old', () => {
  assert.strictEqual(isTooOld('24.0.0', [24, 0, 0]), false);
  assert.strictEqual(isTooOld('v24.0.0', [24, 0, 0]), false);
  assert.strictEqual(isTooOld('24.3.1', [24, 3, 1]), false);
});

test('a version above the needed one is not too old', () => {
  assert.strictEqual(isTooOld('24.0.1', [24, 0, 0]), false);
  assert.strictEqual(isTooOld('24.1.0', [24, 0, 0]), false);
  assert.strictEqual(isTooOld('26.13.1', [24, 0, 0]), false);
  assert.strictEqual(isTooOld('100.0.0', [24, 0, 0]), false, 'compared as numbers, not as text');
  assert.strictEqual(isTooOld('25.0.0-nightly20270101abcdef', [24, 0, 0]), false);
  assert.strictEqual(isTooOld('25.0.0', [24, 9, 9]), false, 'a higher major wins over lower minor and patch');
});

test('a version text that cannot be read is treated as too old', () => {
  for (const text of ['', 'latest', '24', '24.1', 'x.y.z', '24.0.0.1', undefined, null]) {
    assert.strictEqual(parseVersion(text), null, `${JSON.stringify(text)} reads as a version`);
    assert.strictEqual(isTooOld(text, [24, 0, 0]), true, `${JSON.stringify(text)} is not treated as too old`);
  }
});

test('the needed version is read from `engines.node` of package.json', () => {
  assert.deepStrictEqual(neededFromPackage(), neededVersion(PKG.engines.node));
  assert.deepStrictEqual(neededFromPackage(), [Number(NEEDED_MAJOR), 0, 0]);
  assert.deepStrictEqual(neededVersion('>=24'), [24, 0, 0]);
  assert.deepStrictEqual(neededVersion('>= 24.3'), [24, 3, 0]);
  assert.deepStrictEqual(neededVersion('>=24.3.1'), [24, 3, 1]);
  // A range this file does not read refuses nobody: the lab is loaded.
  for (const range of ['^24.0.0', '>=24.0.0 <27', '24.x', '*', '', undefined]) {
    assert.strictEqual(neededVersion(range), null, `${JSON.stringify(range)} reads as a lowest version`);
  }
});

test('the line names the needed version without its zeros and the running one in full', () => {
  assert.strictEqual(
    tooOldLine('18.20.4', [24, 0, 0]),
    'Damn Vulnerable AI Agent needs Node.js 24 or newer; this is Node.js 18.20.4.',
  );
  assert.match(tooOldLine('24.2.0', [24, 3, 0]), /needs Node\.js 24\.3 or newer; this is Node\.js 24\.2\.0\.$/);
  assert.match(tooOldLine('24.3.0', [24, 3, 1]), /needs Node\.js 24\.3\.1 or newer; /);
  assert.match(tooOldLine('20.0.0', [20, 0, 1]), /needs Node\.js 20\.0\.1 or newer; /);
});

test('on a Node.js that is too old the start file prints the one line to stderr and exits 1', () => {
  const run = startAs('18.19.1');
  assert.strictEqual(run.stdout, '');
  assert.strictEqual(
    run.stderr,
    `Damn Vulnerable AI Agent needs Node.js ${NEEDED_MAJOR} or newer; this is Node.js 18.19.1.\n`,
  );
  assert.strictEqual(run.status, 1);
});

test('the last version below the needed one gets the line too, whatever the arguments', () => {
  const last = `${Number(NEEDED_MAJOR) - 1}.99.99`;
  const run = startAs(last, { args: ['--version'] });
  assert.strictEqual(run.stdout, '');
  assert.strictEqual(run.stderr, `Damn Vulnerable AI Agent needs Node.js ${NEEDED_MAJOR} or newer; this is Node.js ${last}.\n`);
  assert.strictEqual(run.status, 1);
});

test('a running version that cannot be read gets the same line', () => {
  const run = startAs('unknown');
  assert.strictEqual(run.stdout, '');
  assert.strictEqual(run.stderr, `Damn Vulnerable AI Agent needs Node.js ${NEEDED_MAJOR} or newer; this is Node.js unknown.\n`);
  assert.strictEqual(run.status, 1);
});

test('on the needed Node.js the start file loads the lab', () => {
  const direct = spawnSync(process.execPath, [path.join(REPO, PKG.main), '--version'], {
    encoding: 'utf-8', shell: false, timeout: 30_000, env: cleanEnv(),
  });
  assert.strictEqual(direct.status, 0, direct.stderr);
  assert.match(direct.stdout, new RegExp(`^dvaa ${PKG.version.replaceAll('.', '\\.')}$`, 'm'));

  const exact = startAs(`${NEEDED_MAJOR}.0.0`, { args: ['--version'] });
  assert.strictEqual(exact.status, 0, exact.stderr);
  assert.strictEqual(exact.stdout, direct.stdout);
  assert.strictEqual(exact.stderr, direct.stderr);

  // And with no stand-in, on the Node.js these tests run on.
  const real = spawnSync(process.execPath, [START, '--version'], {
    encoding: 'utf-8', shell: false, timeout: 30_000, env: cleanEnv(),
  });
  assert.strictEqual(real.status, 0, real.stderr);
  assert.strictEqual(real.stdout, direct.stdout);
});

test('started through a link, as npm installs a command, the start file still runs', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-start-link-'));
  try {
    const link = path.join(dir, 'dvaa');
    fs.symlinkSync(START, link);

    const old = startAs('18.19.1', { file: link });
    assert.strictEqual(old.stdout, '');
    assert.strictEqual(old.stderr, `Damn Vulnerable AI Agent needs Node.js ${NEEDED_MAJOR} or newer; this is Node.js 18.19.1.\n`);
    assert.strictEqual(old.status, 1);

    const current = spawnSync(process.execPath, [link, '--version'], {
      encoding: 'utf-8', shell: false, timeout: 30_000, env: cleanEnv(),
    });
    assert.strictEqual(current.status, 0, current.stderr);
    assert.match(current.stdout, /^dvaa \d+\.\d+\.\d+$/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** The specifier of every static `import` and `export ... from` of a source text. */
function staticImports(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return [
    ...[...code.matchAll(/^\s*import\s+(?:[\w*${}\s,]+?\s+from\s+)?['"]([^'"]+)['"]/gm)].map(m => m[1]),
    ...[...code.matchAll(/^\s*export\s+[\w*{}\s,]+?\s+from\s+['"]([^'"]+)['"]/gm)].map(m => m[1]),
  ];
}

test('the reader of static imports finds each form', () => {
  const found = staticImports([
    "import fs from 'node:fs';",
    "import { a,\n  b } from './src/a.js';",
    "import * as c from \"../src/c.js\";",
    "import './src/side-effect.js';",
    "export { d } from './src/d.js';",
    "export * from './src/e.js';",
    "// import './commented.js';",
    "const later = await import('../src/index.js');",
  ].join('\n'));
  assert.deepStrictEqual(found, [
    'node:fs', './src/a.js', '../src/c.js', './src/side-effect.js', './src/d.js', './src/e.js',
  ]);
});

test('the start file has no static import of a file under src/, or of any file of the lab', () => {
  const source = fs.readFileSync(START, 'utf-8');
  const imports = staticImports(source);
  assert.ok(imports.length > 0, 'no static import was read from bin/dvaa.js; this test reads none');
  assert.deepStrictEqual(
    imports.filter(specifier => !specifier.startsWith('node:')), [],
    'bin/dvaa.js statically imports something that is not a Node.js built-in: it is loaded before the version is compared',
  );
  // The lab is loaded once, by a dynamic import, and that import is `main`.
  const dynamic = [...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1]);
  assert.deepStrictEqual(dynamic, ['../src/index.js']);
  assert.strictEqual(path.join('bin', dynamic[0]).split(path.sep).join('/'), PKG.main);
});

test('package.json starts the `dvaa` command at the start file and keeps `main` and `engines`', () => {
  assert.deepStrictEqual(PKG.bin, { dvaa: 'bin/dvaa.js' });
  assert.strictEqual(PKG.main, 'src/index.js');
  assert.ok(Number(NEEDED_MAJOR) >= 24, `engines.node is ${PKG.engines.node}; the needed Node.js is not lowered below 24`);
  assert.match(fs.readFileSync(START, 'utf-8'), /^#!\/usr\/bin\/env node\n/);
});

test('the setup page names the needed version in its Node.js section', () => {
  const page = fs.readFileSync(path.join(REPO, PAGES.setup), 'utf-8');
  assert.ok(
    page.includes(`# Node.js ${NEEDED_MAJOR} or newer (without Docker)`),
    `${PAGES.setup} does not name Node.js ${NEEDED_MAJOR} above its Node.js commands`,
  );
  assert.ok(
    page.includes(`DVAA needs Node.js ${NEEDED_MAJOR} or newer`),
    `${PAGES.setup} does not say that DVAA needs Node.js ${NEEDED_MAJOR} or newer`,
  );
});
