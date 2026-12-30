/**
 * docs/infrastructure-scenarios.md names the scenarios that do not verify
 * today, and they are the ones CHANGELOG.md names.
 *
 * The list is read from the "do not verify" item of the newest Known gaps
 * entry in CHANGELOG.md. The page has a paragraph that says "do not verify",
 * and the list below it has one item per scenario:
 *
 *   - `scenario-name` ([#103](https://github.com/...)): one short reason.
 *
 * This fails when the page leaves out a scenario the entry names, names one
 * the entry does not, links another issue, or states a number of verifying
 * scenarios that the entry makes untrue. docs/scenarios/README.md is generated
 * from the same entry, and test/scenario-index.test.js holds it.
 *
 * Network-free: reads files of this checkout only.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { issueLink, scenariosThatDoNotVerify } from '../scripts/scenario-known-gaps.mjs';
import { PAGES, REPO_ROOT, readPage } from '../test-support/readme-pages.js';

const CHANGELOG = fs.readFileSync(path.join(REPO_ROOT, 'CHANGELOG.md'), 'utf-8');

/** The items of the list below the page's "do not verify" paragraph, as `{ name, line }`. */
function listedOnPage(page) {
  const lines = page.split('\n');
  const start = lines.findIndex(line => /\bdo not verify\b/.test(line));
  if (start === -1) return [];
  const listed = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') continue;
    if (!line.startsWith('- ')) break;
    listed.push({ name: line.match(/^- `([^`]+)`/)?.[1] ?? line, line });
  }
  return listed;
}

/** What is wrong with the page, given the changelog. Empty when they agree. */
function problems(page, changelog) {
  const gaps = scenariosThatDoNotVerify(changelog);
  const listed = listedOnPage(page);
  const found = [];
  for (const { name, issue } of gaps) {
    const items = listed.filter(item => item.name === name);
    if (items.length === 0) {
      found.push(`${PAGES.scenarios} does not name ${name}, which CHANGELOG.md lists under "do not verify"`);
    } else if (items.length > 1) {
      found.push(`${PAGES.scenarios} names ${name} ${items.length} times under "do not verify"`);
    } else if (!items[0].line.startsWith(`- \`${name}\` (${issueLink(issue)}): `)) {
      found.push(`${PAGES.scenarios} should link ${name} to its issue as ${issueLink(issue)}`);
    }
  }
  for (const { name } of listed) {
    if (!gaps.some(gap => gap.name === name)) {
      found.push(`${PAGES.scenarios} names ${name} under "do not verify", and CHANGELOG.md does not`);
    }
  }
  const withChecks = Number(page.match(/\b([0-9]+) scenarios have expected checks\b/)?.[1]);
  const verifying = page.match(/\b([0-9]+) of those ([0-9]+) verify today\b/);
  if (!verifying) {
    found.push(`${PAGES.scenarios} does not say how many of the ${withChecks} scenarios with expected checks verify today`);
  } else if (Number(verifying[2]) !== withChecks || Number(verifying[1]) !== withChecks - gaps.length) {
    found.push(`${PAGES.scenarios} says "${verifying[0]}", and CHANGELOG.md leaves ${withChecks - gaps.length} of ${withChecks}`);
  }
  return found;
}

const report = found => `\n${found.join('\n')}`;

test('the scenarios page names the scenarios that CHANGELOG.md says do not verify, and no other', () => {
  const found = problems(readPage('scenarios'), CHANGELOG);
  assert.ok(found.length === 0, report(found));
});

test('every scenario CHANGELOG.md says does not verify is a scenario with expected checks', () => {
  for (const { name } of scenariosThatDoNotVerify(CHANGELOG)) {
    const file = path.join(REPO_ROOT, 'scenarios', name, 'expected-checks.json');
    assert.ok(fs.existsSync(file), `scenarios/${name} does not exist`);
    assert.ok(JSON.parse(fs.readFileSync(file, 'utf-8')).length > 0, `${name} has no expected checks`);
  }
});

// A changelog and a page that agree, for the planted faults.
const entry = (...items) => [
  '## 2.0.0', '', '### Known gaps (not fixed here)', '',
  '- **Some scenarios do not verify (#1).**', ...items, '- **Another gap.** `not-a-scenario` (#9).', '',
  '## 1.0.0', '', '### Known gaps', '', '- **Some do not verify.**', '  - `older` (#2): a reason.', '',
].join('\n');
const page = (verifying, ...items) => [
  `5 scenarios have expected checks, and ${verifying} of those 5 verify today.`, '',
  'These do not verify:', '', ...items, '', 'Another paragraph on `other`.', '', '- `other`', '',
].join('\n');
const A = '  - `a` (#3): a reason.';
const B = '  - `b` (#4): a reason.';
const PAGE_A = `- \`a\` (${issueLink(3)}): a reason.`;
const PAGE_B = `- \`b\` (${issueLink(4)}): a reason.`;

test('only the newest Known gaps entry counts, and only its "do not verify" item', () => {
  assert.deepEqual(scenariosThatDoNotVerify(entry(A, B)).map(gap => gap.name), ['a', 'b']);
  assert.deepEqual(problems(page(3, PAGE_A, PAGE_B), entry(A, B)), []);
});

test('planted fault: a scenario the page leaves out, one it adds, a wrong issue and a wrong number are each reported', () => {
  const one = (found, pattern) => {
    assert.equal(found.length, 1, report(found));
    assert.match(found[0], pattern);
  };
  one(problems(page(3, PAGE_A), entry(A, B)), /does not name b, which CHANGELOG\.md lists/);
  one(problems(page(4, PAGE_A, PAGE_B), entry(A)), /names b under "do not verify", and CHANGELOG\.md does not/);
  one(problems(page(4, PAGE_A.replaceAll('3', '7')), entry(A)), /should link a to its issue/);
  one(problems(page(5, PAGE_A), entry(A)), /says "5 of those 5 verify today", and CHANGELOG\.md leaves 4 of 5/);
});

test('planted fault: a changelog entry this test cannot read is an error, not an empty list', () => {
  assert.throws(() => scenariosThatDoNotVerify('## 1.0.0\n'), /no "### Known gaps" entry/);
  assert.throws(() => scenariosThatDoNotVerify(entry('  - a, for a reason')), /expected "  - `scenario` \(#issue\): reason"/);
  assert.throws(() => scenariosThatDoNotVerify(entry()), /names no scenario/);
});
