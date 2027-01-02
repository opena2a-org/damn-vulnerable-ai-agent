/**
 * What the npm tarball holds.
 *
 * `.npmignore` decides what `npm publish` ships. Test files and media are for
 * people working in the repository: the unit tests beside the sources, the
 * helpers under test-support/, the fleet runner, and the screenshots, demo
 * recordings and tapes under docs/. None of them is read at run time.
 *
 * The file list comes from `npm pack --dry-run --offline`, which packs
 * nothing and opens no connection. The README is checked too, and with it the
 * pages under docs/ that own its former sections: with the media out of the
 * tarball, an image link that is a path inside the package points at a file
 * the package does not hold, so each image is an absolute URL.
 */

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readmeAndPages } from '../test-support/readme-pages.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function packedFiles() {
  const result = spawnSync(
    'npm',
    ['pack', '--dry-run', '--json', '--offline', '--ignore-scripts', '--no-update-notifier', '--logs-max=0'],
    { cwd: REPO, encoding: 'utf-8', shell: process.platform === 'win32' },
  );
  assert.strictEqual(
    result.status, 0,
    `npm pack --dry-run failed: ${result.error ? result.error.message : result.stderr}`,
  );
  const [pack] = JSON.parse(result.stdout);
  return pack.files.map(file => file.path);
}

function sourceFiles(dir) {
  return fs.readdirSync(path.join(REPO, dir), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name !== '.DS_Store' && !entry.name.endsWith('.test.js'))
    .map(entry => path.relative(REPO, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
}

// Listed before the pack, so a file another test writes and removes while
// this one runs is not counted as a source the tarball lost.
const RUNTIME_DIRS = ['src', 'public'];
const sourcesBeforePack = new Map(RUNTIME_DIRS.map(dir => [dir, sourceFiles(dir)]));

const files = packedFiles();

function assertNonePacked(matches, what) {
  const offenders = files.filter(matches);
  assert.deepStrictEqual(
    offenders, [],
    `the npm tarball holds ${what}; add a pattern to .npmignore:\n${offenders.map(f => `  ${f}`).join('\n')}`,
  );
}

test('the tarball holds no test file', () => {
  assertNonePacked(f => f.endsWith('.test.js'), 'unit tests');
  assertNonePacked(f => f.startsWith('test/') || f.startsWith('test-support/'), 'test directories');
  assertNonePacked(f => f === 'test-playground-api.sh' || f === 'scripts/test-fleet.mjs', 'test runners');
});

test('the tarball holds no screenshot, recording or tape', () => {
  assertNonePacked(f => /\.(png|gif|tape)$/i.test(f), 'media files');
  assertNonePacked(f => f.startsWith('docs/screenshots/'), 'the screenshots directory');
});

test('the tarball still holds what the program runs', () => {
  const packed = new Set(files);
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf-8'));
  for (const needed of ['package.json', 'README.md', 'LICENSE', pkg.main, ...Object.values(pkg.bin)]) {
    assert.ok(packed.has(needed), `${needed} is missing from the npm tarball`);
  }

  // The `dvaa` command starts at a file of its own, outside src/, which
  // compares the Node.js version and then loads `main`. Both are packed.
  assert.strictEqual(pkg.bin.dvaa, 'bin/dvaa.js');
  assert.notStrictEqual(pkg.bin.dvaa, pkg.main);
  assert.ok(packed.has('bin/dvaa.js'), 'bin/dvaa.js, the start file of the `dvaa` command, is missing from the npm tarball');

  // Every source the exclusions were not written for is still there: the
  // runtime tree and the dashboard assets.
  for (const [dir, sources] of sourcesBeforePack) {
    assert.ok(sources.length > 0, `${dir}/ has no files`);
    const missing = sources.filter(f => !packed.has(f) && fs.existsSync(path.join(REPO, f)));
    assert.deepStrictEqual(missing, [], `files under ${dir}/ are missing from the npm tarball`);
  }
  assert.ok(files.some(f => f.startsWith('scenarios/')), 'scenarios/ is missing from the npm tarball');
  assert.ok(files.some(f => f.startsWith('scripts/')), 'scripts/ is missing from the npm tarball');
});

/** The target of every image in a markdown text. */
function imageTargets(text) {
  return [
    ...[...text.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)/g)].map(m => m[1]),
    ...[...text.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']?([^"'\s>]+)/gi)].map(m => m[1]),
  ];
}

test('every image of the README and of its pages is an absolute URL, not a file inside the package', () => {
  const texts = readmeAndPages();
  assert.ok(imageTargets(texts[0].text).length > 0, 'the README has no image; this test reads none');
  // The README held ten images (badges included) before its sections moved to
  // pages; the moved ones are read where they are now.
  const targets = texts.flatMap(({ text }) => imageTargets(text));
  assert.ok(targets.length >= 10, `the README and its pages hold ${targets.length} images; ten are expected`);
  for (const { file, text } of texts) {
    const relative = imageTargets(text).filter(target => !/^https:\/\//.test(target));
    assert.deepStrictEqual(
      relative, [],
      `${file}: images that are paths inside the package do not ship in the npm tarball; `
        + 'link each by absolute URL (https://raw.githubusercontent.com/<owner>/<repo>/main/<path>)',
    );
  }

  // An image that lives in this repository is linked from the default branch
  // and names a file that exists there.
  const RAW = 'https://raw.githubusercontent.com/opena2a-org/damn-vulnerable-ai-agent/main/';
  const own = targets.filter(target => target.startsWith('https://raw.githubusercontent.com/'));
  assert.ok(imageTargets(texts[0].text).some(target => target.startsWith(RAW)), 'the README links no image of this repository');
  for (const target of own) {
    assert.ok(target.startsWith(RAW), `${target} is not under ${RAW}`);
    const file = decodeURIComponent(target.slice(RAW.length));
    assert.ok(fs.existsSync(path.join(REPO, file)), `${target} names ${file}, which is not in the repository`);
  }
});
