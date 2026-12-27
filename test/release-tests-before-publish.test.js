/**
 * The two workflows a `v*` tag starts publish only after the test suite has
 * passed for the tagged commit.
 *
 * Each workflow is read from .github/workflows as text. Its `test` job runs
 * `npm test` on the checked-out tag, and every other job needs `test`. A job
 * with an `if:` could run after a failed `test`, and `continue-on-error` would
 * let a failed suite count as passed, so neither appears.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Job id -> the lines of the job, comments left out.
function jobsOf(file) {
  const lines = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', file), 'utf8')
    .split('\n')
    .filter((line) => !/^\s*(#|$)/.test(line));
  const start = lines.indexOf('jobs:');
  assert.notEqual(start, -1, `${file} has no jobs`);
  const jobs = new Map();
  let current;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const id = line.match(/^ {2}([\w-]+):\s*$/)?.[1];
    if (id) jobs.set(id, current = []);
    else current.push(line);
  }
  return jobs;
}

for (const [file, publishJob] of [['release.yml', 'release'], ['docker-publish.yml', 'build-and-push']]) {
  test(`${file} publishes only after npm test passed`, () => {
    const jobs = jobsOf(file);
    assert.ok(jobs.has('test'), `${file} has no test job`);
    assert.ok(jobs.has(publishJob), `${file} has no ${publishJob} job`);

    const suite = jobs.get('test');
    assert.ok(suite.includes('      - run: npm test'), `the test job of ${file} does not run npm test`);
    assert.ok(!suite.some((line) => /^\s+ref:/.test(line)), `the test job of ${file} checks out another ref`);

    for (const [id, lines] of jobs) {
      assert.ok(!lines.some((line) => /continue-on-error:/.test(line)), `${file} job ${id} continues on error`);
      assert.ok(!lines.some((line) => /^ {4}if:/.test(line)), `${file} job ${id} has an if:`);
      if (id !== 'test') assert.ok(lines.includes('    needs: test'), `${file} job ${id} does not need test`);
    }
  });
}
