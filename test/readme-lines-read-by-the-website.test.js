/**
 * Three lines of the README are read by another repository.
 *
 * The OpenA2A website states how many agents, challenges and scenarios DVAA
 * has. Its fact check reads those numbers from the README on main, by the three
 * patterns below. A README without one of the lines makes that check fail on
 * every run, in a repository that did not change. So the lines are a contract,
 * and it is held here, where the README is edited:
 *   - the README matches each pattern;
 *   - it states one scenarios count at the start of a line, and no second one;
 *   - each number is the one its owner states: the agent registry and the
 *     attack categories page for the fleet, docs/ctf-challenges.md for the
 *     challenges, docs/infrastructure-scenarios.md for the scenarios.
 *
 * To reword a line, change the website's reader first, then the pattern here.
 *
 * Network-free: reads files of this checkout only.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getAllAgents } from '../src/core/agents.js';
import { PAGES, readPage, readReadme } from '../test-support/readme-pages.js';

const KEEP = "the OpenA2A website's fact check reads this line from the README on main; keep it, or change the website's reader first";

// The website's patterns, as its fact check has them. Do not loosen one here alone.
const FLEET = /[0-9]+ agents, [0-9]+ vulnerability categories, [0-9]+ protocols/gm;
const CTF = /[0-9]+ challenges across [0-9]+ difficulty levels \([0-9,]+ total points\)/gm;
const SCENARIOS = /^[0-9]+ (real-world )?scenarios /gm;

/** The numbers of a text, in order: "5,900 total points" gives 5900. */
const numbers = text => (text.match(/[0-9][0-9,]*/g) || []).map(n => Number(n.replace(/,/g, '')));

/** The numbers of the one place where a page states its count. */
function numbersOfPage(key, pattern) {
  const found = readPage(key).match(pattern) || [];
  assert.equal(found.length, 1, `${PAGES[key]} should state its count once, as ${pattern}`);
  return numbers(found[0]);
}

/** The fleet numbers, from where test/readme-front-door.test.js takes them. */
function fleetNumbers() {
  const agents = getAllAgents();
  const categories = readPage('attackCategories').split('\n')
    .filter(line => line.startsWith('|') && !/^\|\s*(Category\b|-+)/.test(line));
  return [agents.length, categories.length, new Set(agents.map(a => a.protocol)).size];
}

const LINES = [
  { name: 'fleet', pattern: FLEET, owner: `the agent registry and ${PAGES.attackCategories}`, expected: fleetNumbers },
  { name: 'CTF', pattern: CTF, owner: PAGES.ctfChallenges, expected: () => numbersOfPage('ctfChallenges', CTF) },
  // The page's sentence goes on with a comma, so its count is read without the space after it.
  { name: 'scenarios', pattern: SCENARIOS, owner: PAGES.scenarios, expected: () => numbersOfPage('scenarios', /^[0-9]+ (real-world )?scenarios\b/gm) },
];

/** What is wrong with one of the lines in a README text, or null. */
function problem({ name, pattern, owner, expected }, readme) {
  const found = readme.match(pattern) || [];
  if (found.length !== 1) return `README.md states the ${name} line ${found.length} times, not once, as ${pattern}: ${KEEP}`;
  const stated = numbers(found[0]);
  const owned = expected();
  if (stated.join() !== owned.join()) return `README.md states ${stated.join(', ')} in the ${name} line, and ${owner} has ${owned.join(', ')}: ${KEEP}`;
  return null;
}

const README = readReadme();

for (const line of LINES) {
  test(`the README states the ${line.name} line the website reads, once, with the numbers of ${line.owner}`, () => {
    const found = problem(line, README);
    assert.ok(found === null, found);
  });

  test(`planted fault: a README whose ${line.name} line is gone, doubled or has another number is found`, () => {
    const [stated] = README.match(line.pattern) || [];
    assert.ok(stated, `README.md has no ${line.name} line: ${KEEP}`);
    const gone = problem(line, README.replace(stated, ''));
    assert.ok(gone?.includes('0 times') && gone.endsWith(KEEP), gone);
    const doubled = problem(line, `${README}\n${stated}\n`);
    assert.ok(doubled?.includes('2 times') && doubled.endsWith(KEEP), doubled);
    const wrong = problem(line, README.replace(stated, stated.replace(/[0-9]+/, n => String(Number(n) + 1))));
    assert.ok(wrong?.includes(line.owner) && wrong.endsWith(KEEP), wrong);
  });
}
