/**
 * A tag that differs from package.json publishes nothing, and image-check.yml
 * builds what docker-publish.yml builds without publishing it.
 *
 * The tag. A `v*` tag starts release.yml and docker-publish.yml. In both, the
 * step right after checkout in the `test` job compares the tag with the version
 * in package.json. Its `run:` block is read from each file and run as written
 * under `bash -e`, the shell GitHub Actions uses when a step names none, in a
 * directory whose package.json carries the version under test.
 *
 * The workflows. They are read as text, comments left out:
 *   - the tag step is the same text in both files and stands right after
 *     checkout, before `npm ci`;
 *   - every action of image-check.yml is in docker-publish.yml at the same commit;
 *   - the platforms, context, provenance, SBOM and labels are the same;
 *   - image-check.yml pushes nothing, reads no secret, logs in nowhere, holds
 *     no permission but `contents: read` and keeps its cache in its own scope.
 *
 * Each check is a function of the workflow texts. The last tests plant a fault
 * in a copy of the texts, one at a time, and hold that the check fails on it.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TAG_STEP = 'The tag is v and the version in package.json';
const TAG_WORKFLOWS = ['release.yml', 'docker-publish.yml'];
const CHECK = 'image-check.yml';
const PUBLISH = 'docker-publish.yml';

const WORKFLOWS = Object.fromEntries([...TAG_WORKFLOWS, CHECK].map((file) => [
  file, fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', file), 'utf8'),
]));

const indentOf = (line) => line.search(/\S/);
const codeLines = (text) => text.split('\n').filter((line) => !/^\s*(#|$)/.test(line));

/** The steps of one job, each as its lines, comments left out. */
function stepsOf(texts, file, job) {
  const lines = codeLines(texts[file]);
  const start = lines.indexOf(`  ${job}:`);
  assert.notEqual(start, -1, `${file} has no ${job} job`);
  const steps = [];
  for (const line of lines.slice(start + 1)) {
    if (indentOf(line) <= 2) break;
    if (/^ {6}- /.test(line)) steps.push([line]);
    else if (steps.length) steps.at(-1).push(line);
  }
  return steps;
}

/** The lines under `key: |` in a step, with their indentation removed. */
function blockOf(step, key) {
  const at = step.findIndex((line) => line.trim() === `${key}: |`);
  assert.notEqual(at, -1, `step "${step[0].trim()}" has no ${key}: | block`);
  const body = [];
  for (const line of step.slice(at + 1)) {
    if (indentOf(line) <= indentOf(step[at])) break;
    body.push(line);
  }
  const indent = Math.min(...body.map(indentOf));
  return `${body.map((line) => line.slice(indent)).join('\n')}\n`;
}

/** The value of `key:` in a step, or undefined. */
const valueOf = (step, key) => step.map((line) => line.trim())
  .find((line) => line.startsWith(`${key}: `))?.slice(key.length + 2);

function tagStep(texts, file) {
  const step = stepsOf(texts, file, 'test').find(([first]) => first.trim() === `- name: ${TAG_STEP}`);
  assert.ok(step, `the test job of ${file} has no step named "${TAG_STEP}"`);
  return step;
}

const usesOf = (text) => codeLines(text)
  .map((line) => line.match(/^\s*(?:- )?uses:\s*(\S+)/)?.[1]).filter(Boolean);

function runTagStep(texts, file, { tag, version }) {
  const script = blockOf(tagStep(texts, file), 'run');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-tag-version-'));
  try {
    const work = path.join(dir, 'work');
    fs.mkdirSync(work);
    fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'damn-vulnerable-ai-agent', version }));
    fs.writeFileSync(path.join(dir, 'step.sh'), script);
    const run = spawnSync('bash', ['-e', path.join(dir, 'step.sh')], {
      cwd: work, env: { PATH: process.env.PATH, HOME: dir, GITHUB_REF_NAME: tag }, encoding: 'utf8', timeout: 60_000,
    });
    return { status: run.status, output: `${run.stdout}${run.stderr}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// The checks. Each takes the workflow texts and throws on a fault.

function tagIsAccepted(texts, file) {
  const run = runTagStep(texts, file, { tag: 'v0.10.0', version: '0.10.0' });
  assert.equal(run.status, 0, `${file} refuses the tag v0.10.0 with 0.10.0 in package.json: ${run.output}`);
}

function tagIsRefused(texts, file, tag) {
  const run = runTagStep(texts, file, { tag, version: '0.10.0' });
  assert.equal(run.status, 1, `${file} does not refuse the tag '${tag}' with 0.10.0 in package.json: ${run.output}`);
  const error = run.output.split('\n').find((line) => line.startsWith('::error::')) ?? '';
  assert.ok(error.includes(`'${tag}'`) && error.includes("'0.10.0'"),
    `the error line of ${file} does not name both the tag '${tag}' and the version '0.10.0': ${run.output}`);
}

function tagStepComesFirst(texts, file) {
  const steps = stepsOf(texts, file, 'test');
  const at = steps.indexOf(steps.find(([first]) => first.trim() === `- name: ${TAG_STEP}`));
  const install = steps.findIndex(([first]) => first.trim() === '- run: npm ci');
  assert.notEqual(at, -1, `the test job of ${file} has no step named "${TAG_STEP}"`);
  assert.notEqual(install, -1, `the test job of ${file} does not run npm ci`);
  assert.ok(at < install, `the tag step of ${file} stands after npm ci`);
  assert.ok(at === 1 && /uses: actions\/checkout@/.test(steps[0][0]), `the tag step of ${file} is not right after checkout`);
}

function tagStepReadsTheEnvironment(texts, file) {
  const step = tagStep(texts, file).join('\n');
  assert.ok(!step.includes('${{'), `the tag step of ${file} holds an expression`);
  assert.ok(!/^\s*(if|continue-on-error):/m.test(step), `the tag step of ${file} can be skipped or ignored`);
}

function tagStepIsOneText(texts) {
  const [a, b] = TAG_WORKFLOWS.map((file) => tagStep(texts, file).join('\n'));
  assert.equal(a, b, 'the tag step differs between release.yml and docker-publish.yml');
}

function actionsAreThePublishedOnes(texts) {
  const published = usesOf(texts[PUBLISH]);
  const used = usesOf(texts[CHECK]);
  assert.ok(used.length > 0, `${CHECK} uses no action`);
  for (const action of used) {
    assert.match(action, /@[0-9a-f]{40}$/, `${CHECK} uses ${action}, which is not pinned to a commit`);
    assert.ok(published.includes(action), `${CHECK} uses ${action}, which ${PUBLISH} does not`);
  }
}

const buildSteps = (texts, file, job) => stepsOf(texts, file, job)
  .filter((step) => step.some((line) => line.includes('uses: docker/build-push-action@')));

function buildIsThePublishedOne(texts) {
  const [published] = buildSteps(texts, PUBLISH, 'build-and-push');
  const [both, loaded, ...rest] = buildSteps(texts, CHECK, 'image');
  assert.ok(published && both && loaded && rest.length === 0, `${CHECK} does not hold two builds, or ${PUBLISH} holds none`);
  for (const key of ['platforms', 'context', 'provenance', 'sbom']) {
    assert.ok(valueOf(published, key), `the build of ${PUBLISH} has no ${key}`);
    assert.equal(valueOf(both, key), valueOf(published, key), `${key} differs between ${CHECK} and ${PUBLISH}`);
  }
  assert.equal(valueOf(loaded, 'context'), valueOf(published, 'context'), `the context of the loaded image differs from ${PUBLISH}`);
  for (const step of [both, loaded]) {
    assert.equal(blockOf(step, 'labels'), blockOf(published, 'labels'), `the labels differ between ${CHECK} and ${PUBLISH}`);
  }
}

function nothingIsPublished(texts) {
  const code = codeLines(texts[CHECK]).join('\n');
  assert.doesNotMatch(code, /\bpush\s*[:=]\s*['"]?true/i, `${CHECK} pushes an image`);
  assert.doesNotMatch(code, /type=registry/, `${CHECK} writes to a registry`);
  assert.doesNotMatch(code, /\bdocker(?: \w+)? push\b/, `${CHECK} pushes an image`);
}

function noSecretIsRead(texts) {
  assert.doesNotMatch(codeLines(texts[CHECK]).join('\n'), /\bsecrets\s*[.[]|\bgithub\.token\b/, `${CHECK} reads a secret`);
}

function nothingLogsIn(texts) {
  assert.doesNotMatch(codeLines(texts[CHECK]).join('\n'), /login-action|\bdocker login\b/, `${CHECK} logs in to a registry`);
}

function onlyContentsAreRead(texts) {
  const lines = codeLines(texts[CHECK]);
  const blocks = lines.flatMap((line, i) => {
    if (!/^\s*permissions:/.test(line)) return [];
    const body = lines.slice(i + 1);
    const end = body.findIndex((next) => indentOf(next) <= indentOf(line));
    return [[line.trim(), ...body.slice(0, end === -1 ? undefined : end).map((next) => next.trim())]];
  });
  assert.deepEqual(blocks, [['permissions:', 'contents: read']], `${CHECK} holds a permission other than contents: read`);
}

function cacheIsItsOwn(texts) {
  const caches = codeLines(texts[CHECK]).filter((line) => /^\s*cache-(from|to):/.test(line));
  assert.ok(caches.length > 0, `${CHECK} names no cache`);
  for (const line of caches) {
    assert.match(line, /,scope=image-check$/, `${CHECK} has a cache outside its own scope: ${line.trim()}`);
  }
  assert.ok(!codeLines(texts[PUBLISH]).some((line) => line.includes('scope=image-check')), `${PUBLISH} uses the cache of ${CHECK}`);
}

// ---------------------------------------------------------------------------

const WRONG_TAGS = ['v0.10.1', '0.10.0', 'v0.10.0-rc.1', ''];

for (const file of TAG_WORKFLOWS) {
  test(`${file}: the tag v0.10.0 passes with 0.10.0 in package.json`, () => tagIsAccepted(WORKFLOWS, file));
  for (const tag of WRONG_TAGS) {
    test(`${file}: the tag '${tag}' fails with 0.10.0 in package.json`, () => tagIsRefused(WORKFLOWS, file, tag));
  }
  test(`${file}: the tag step stands right after checkout, before npm ci`, () => tagStepComesFirst(WORKFLOWS, file));
  test(`${file}: the tag step reads the tag from the environment and always runs`, () => tagStepReadsTheEnvironment(WORKFLOWS, file));
}

test('the tag step is the same text in both files', () => tagStepIsOneText(WORKFLOWS));
test('image-check.yml uses only actions of docker-publish.yml, at the same commits', () => actionsAreThePublishedOnes(WORKFLOWS));
test('image-check.yml builds the platforms, context, provenance, SBOM and labels of docker-publish.yml', () => buildIsThePublishedOne(WORKFLOWS));
test('image-check.yml pushes nothing', () => nothingIsPublished(WORKFLOWS));
test('image-check.yml reads no secret', () => noSecretIsRead(WORKFLOWS));
test('image-check.yml logs in to no registry', () => nothingLogsIn(WORKFLOWS));
test('image-check.yml holds no permission but contents: read', () => onlyContentsAreRead(WORKFLOWS));
test('image-check.yml keeps its cache in a scope of its own', () => cacheIsItsOwn(WORKFLOWS));

// ---------------------------------------------------------------------------
// The planted faults: [what is planted, file, text, replacement, check, failure].

const COMPARE = 'if [ "$tag" != "v$version" ]; then';
const STEP_HEAD = `      - name: ${TAG_STEP}\n`;
const moveAfterInstall = (text) => {
  const start = text.indexOf(STEP_HEAD);
  const end = text.indexOf('      - uses: actions/setup-node@', start);
  const step = text.slice(start, end);
  return (text.slice(0, start) + text.slice(end)).replace('      - run: npm ci\n', `      - run: npm ci\n${step}`);
};

const FAULTS = [
  ...TAG_WORKFLOWS.flatMap((file) => [
    ['the comparison refuses every tag', file, COMPARE, 'if true; then',
      (t) => tagIsAccepted(t, file), /refuses the tag v0\.10\.0/],
    ...WRONG_TAGS.map((tag) => [`the comparison accepts every tag, asked with '${tag}'`, file, COMPARE, 'if false; then',
      (t) => tagIsRefused(t, file, tag), /does not refuse the tag/]),
    ['the error line leaves out the version', file, "is '$version': the tag must be 'v$version'", 'differs',
      (t) => tagIsRefused(t, file, 'v0.10.1'), /does not name both/],
    ['the tag step is gone', file, STEP_HEAD, '      - name: Another step\n',
      (t) => tagStepComesFirst(t, file), /has no step named/],
    ['the tag step stands after npm ci', file, null, moveAfterInstall,
      (t) => tagStepComesFirst(t, file), /stands after npm ci/],
    ['a step stands between checkout and the tag step', file, STEP_HEAD, `      - run: true\n${STEP_HEAD}`,
      (t) => tagStepComesFirst(t, file), /is not right after checkout/],
    ['the tag is pasted in through an expression', file, '"${GITHUB_REF_NAME:-}"', '"${{ github.ref_name }}"',
      (t) => tagStepReadsTheEnvironment(t, file), /holds an expression/],
    ['the tag step may fail', file, STEP_HEAD, `${STEP_HEAD}        continue-on-error: true\n`,
      (t) => tagStepReadsTheEnvironment(t, file), /can be skipped or ignored/],
  ]),
  ['the tag step differs in one file', 'release.yml', COMPARE, 'if [ "$tag" = "v$version-rc" ]; then',
    tagStepIsOneText, /differs between release\.yml and docker-publish\.yml/],
  ['an action at another commit', CHECK, '8d2750c68a42422c14e847fe6c8ac0403b4cbd6f', '0'.repeat(40),
    actionsAreThePublishedOnes, /uses docker\/setup-buildx-action@0{40}, which docker-publish\.yml does not/],
  ['an action at a tag', CHECK, 'setup-qemu-action@c7c53464625b32c7a7e944ae62b3e17d2b600130', 'setup-qemu-action@v3',
    actionsAreThePublishedOnes, /not pinned to a commit/],
  ['one platform left out', CHECK, 'linux/amd64,linux/arm64', 'linux/amd64',
    buildIsThePublishedOne, /platforms differs/],
  ['another context', CHECK, 'context: .\n', 'context: ./src\n', buildIsThePublishedOne, /context differs/],
  ['less provenance', CHECK, 'provenance: mode=max', 'provenance: mode=min', buildIsThePublishedOne, /provenance differs/],
  ['no SBOM in the first build', CHECK, 'sbom: true', 'sbom: false', buildIsThePublishedOne, /sbom differs/],
  ['another label', CHECK, 'image.title=DVAA', 'image.title=Other', buildIsThePublishedOne, /the labels differ/],
  ['a push', CHECK, 'load: true', 'push: true', nothingIsPublished, /pushes an image/],
  ['a registry output', CHECK, 'type=oci,', 'type=registry,', nothingIsPublished, /writes to a registry/],
  ['a push from a script', CHECK, 'docker exec "$CONTAINER" whoami', 'docker push "$IMAGE"', nothingIsPublished, /pushes an image/],
  ['a secret', CHECK, 'IMAGE: dvaa:image-check', 'IMAGE: ${{ secrets.DOCKERHUB_TOKEN }}', noSecretIsRead, /reads a secret/],
  ['a login action', CHECK, 'uses: docker/setup-qemu-action@c7c53464625b32c7a7e944ae62b3e17d2b600130',
    'uses: docker/login-action@c94ce9fb468520275223c153574b00df6fe4bcc9', nothingLogsIn, /logs in to a registry/],
  ['one more permission', CHECK, '  contents: read\n', '  contents: read\n  packages: write\n',
    onlyContentsAreRead, /permission other than contents: read/],
  ['a permission on the job', CHECK, '    timeout-minutes: 20\n', '    timeout-minutes: 20\n    permissions: write-all\n',
    onlyContentsAreRead, /permission other than contents: read/],
  ['a cache in the default scope', CHECK, 'cache-to: type=gha,mode=max,scope=image-check', 'cache-to: type=gha,mode=max',
    cacheIsItsOwn, /cache outside its own scope/],
  ['the publish build reads the cache of the check', PUBLISH, 'cache-from: type=gha', 'cache-from: type=gha,scope=image-check',
    cacheIsItsOwn, /uses the cache of image-check\.yml/],
];

for (const [what, file, from, to, check, failure] of FAULTS) {
  test(`planted in ${file}, the check fails: ${what}`, (t) => {
    const text = WORKFLOWS[file];
    const planted = from === null ? to(text) : text.replace(from, () => to);
    assert.notEqual(planted, text, 'the fault was not planted');
    assert.throws(() => check({ ...WORKFLOWS, [file]: planted }), (error) => {
      assert.equal(error.name, 'AssertionError', String(error));
      assert.match(error.message, failure);
      t.diagnostic(error.message.split('\n')[0]);
      return true;
    });
  });
}
