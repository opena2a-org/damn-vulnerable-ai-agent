/**
 * Every stated number of scenarios is the number the scenarios folder holds.
 *
 * One scenario is one directory in scenarios/, apart from scenarios/examples,
 * which holds example attack scripts. The scenario browser, `dvaa scan --list`
 * and docs/scenarios/README.md list the folder by the same rule.
 *
 * STATED lists each place where a page states such a number, with the pattern
 * that finds it and the number it must have. A new scenario therefore fails
 * this test until each of these pages is true again. docs/scenarios/README.md
 * is generated, and test/scenario-index.test.js holds it.
 *
 * Network-free: reads files of this checkout only.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PAGES, REPO_ROOT } from '../test-support/readme-pages.js';

const SCENARIOS_DIR = path.join(REPO_ROOT, 'scenarios');
const RELEASE_SMOKE = 'docs/testing/release-smoke.md';

const scenarios = fs.readdirSync(SCENARIOS_DIR, { withFileTypes: true })
  .filter(e => e.isDirectory() && e.name !== 'examples')
  .map(e => ({
    name: e.name,
    expected: JSON.parse(fs.readFileSync(path.join(SCENARIOS_DIR, e.name, 'expected-checks.json'), 'utf-8')),
    readme: fs.readFileSync(path.join(SCENARIOS_DIR, e.name, 'README.md'), 'utf-8'),
  }));

const chains = scenarios.filter(s => /^\*\*Category:\*\* Multi-Step Attack Chain\s*$/m.test(s.readme));

const ALL = { what: 'scenarios', count: scenarios.length };
const WITH_CHECKS = { what: 'scenarios with expected checks', count: scenarios.filter(s => s.expected.length > 0).length };
const WITHOUT_CHECKS = { what: 'scenarios without expected checks', count: scenarios.filter(s => s.expected.length === 0).length };
const CHAINS = { what: 'multi-step attack chains', count: chains.length };

const STATED = [
  { file: 'README.md', pattern: /^([0-9]+) (?:real-world )?scenarios /gm, ...ALL },
  { file: PAGES.scenarios, pattern: /^([0-9]+) (?:real-world )?scenarios\b/gm, ...ALL },
  { file: PAGES.scenarios, pattern: /\b([0-9]+) multi-step attack chains\b/g, ...CHAINS },
  { file: PAGES.scenarios, pattern: /\b([0-9]+) scenarios have expected checks\b/g, ...WITH_CHECKS },
  { file: PAGES.scenarios, pattern: /\bThe other ([0-9]+) have none yet\b/g, ...WITHOUT_CHECKS },
  { file: PAGES.cli, pattern: /\ball ([0-9]+) scenarios\b/g, ...ALL },
  { file: RELEASE_SMOKE, pattern: /\b([0-9]+) scenario cards\b/g, ...ALL },
  { file: RELEASE_SMOKE, pattern: /\b([0-9]+) scenarios listed\b/g, ...ALL },
];

const read = file => fs.readFileSync(path.join(REPO_ROOT, file), 'utf-8');

/** What is wrong with one stated number in a page's text, or null. */
function problem({ file, pattern, what, count }, text) {
  const found = [...text.matchAll(pattern)];
  if (found.length !== 1) return `${file} should state its number of ${what} once, as ${pattern}, and states it ${found.length} times`;
  const stated = Number(found[0][1]);
  return stated === count ? null : `${file} states ${stated} ${what}, and scenarios/ holds ${count}: correct the number in ${file}`;
}

for (const place of STATED) {
  test(`${place.file} states the number of ${place.what} that scenarios/ holds (${place.pattern})`, () => {
    const found = problem(place, read(place.file));
    assert.ok(found === null, found);
  });
}

test('planted fault: one more scenario in the folder makes every stated number of scenarios untrue', () => {
  for (const place of STATED) {
    const found = problem({ ...place, count: place.count + 1 }, read(place.file));
    assert.ok(found?.includes(`scenarios/ holds ${place.count + 1}`), `${place.file}, ${place.pattern}: ${found}`);
  }
});

test(`${PAGES.scenarios} lists every multi-step attack chain once, and no other scenario`, () => {
  // The table writes a name with non-breaking hyphens.
  const section = read(PAGES.scenarios).split(/^## Multi-Step Attack Chains$/m)[1] ?? '';
  const listed = section.split('\n')
    .filter(line => line.startsWith('|') && !/^\|\s*(Scenario\b|-+)/.test(line))
    .map(line => line.split('|')[1].trim().replaceAll('&#8209;', '-'));
  assert.deepEqual(listed.sort(), chains.map(s => s.name).sort());
});
