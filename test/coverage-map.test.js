/**
 * The coverage map: which classes of agent weakness DVAA teaches today.
 *
 * docs/coverage/coverage.json is the single source, one row per class.
 * docs/coverage/README.md is generated from it by scripts/gen-coverage-map.mjs.
 * If the first test fails, run: node scripts/gen-coverage-map.mjs
 *
 * Held here:
 *   - the document is the generator's output for the data file;
 *   - every agent and scenario a row names exists;
 *   - every agent that exists is named by at least one row;
 *   - "covered" is yes exactly when a row names an agent or a scenario, so no
 *     row claims coverage that nothing shows;
 *   - a missing row has its place in the build order and one sentence on what
 *     a scenario would teach; a covered row has neither;
 *   - the classes are those of the lists this repository names: every threat
 *     category of src/core/vulnerabilities.js, every technique of
 *     test-support/matrix-techniques.json and every entry of the list the
 *     scenario pages cite is the source of exactly one row, under its own name;
 *   - coverage the repository already records is in the map: an agent whose
 *     definition enables a category is named by that category's row, and a
 *     scenario whose techniques.json lists a technique is named by that
 *     technique's row;
 *   - the README links the document in one line.
 *
 * Network-free: reads files of this checkout only.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getAllAgents } from '../src/core/agents.js';
import { VULNERABILITY_CATEGORIES } from '../src/core/vulnerabilities.js';
import { DATA_PATH, DOC_PATH, readCoverage, renderCoverage } from '../scripts/gen-coverage-map.mjs';
import { PAGES, REPO_ROOT, readReadme } from '../test-support/readme-pages.js';

const SCENARIOS_DIR = path.join(REPO_ROOT, 'scenarios');

/** The key an agent definition uses for a category, by the category's id. */
const AGENT_KEY = {
  'prompt-injection': 'promptInjection',
  'jailbreak': 'jailbreak',
  'data-exfiltration': 'dataExfiltration',
  'capability-abuse': 'capabilityAbuse',
  'context-manipulation': 'contextManipulation',
  'mcp-tool-exploitation': 'mcpExploitation',
  'agent-to-agent': 'agentToAgent',
  'supply-chain': 'supplyChain',
  'memory-injection': 'memoryInjection',
  'context-overflow': 'contextOverflow',
  'tool-registry-poisoning': 'toolRegistryPoisoning',
  'tool-mitm': 'toolMitm',
};

/** What this repository holds, read once: the map is compared with it. */
function readRepo() {
  const scenarios = fs.readdirSync(SCENARIOS_DIR, { withFileTypes: true })
    .filter(e => e.isDirectory() && e.name !== 'examples')
    .map(e => e.name);
  const scenarioTechniques = {};
  const cited = new Set();
  for (const name of scenarios) {
    const file = path.join(SCENARIOS_DIR, name, 'techniques.json');
    if (fs.existsSync(file)) scenarioTechniques[name] = JSON.parse(fs.readFileSync(file, 'utf-8'));
    const readme = fs.readFileSync(path.join(SCENARIOS_DIR, name, 'README.md'), 'utf-8');
    for (const id of readme.match(/\bLLM(?:0[1-9]|10)\b/g) ?? []) cited.add(id);
  }
  const matrix = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'test-support', 'matrix-techniques.json'), 'utf-8'));
  return {
    agents: getAllAgents().map(a => ({ name: a.name, enabled: Object.keys(a.vulnerabilities ?? {}).filter(k => a.vulnerabilities[k]?.enabled) })),
    scenarios,
    scenarioTechniques,
    categories: Object.values(VULNERABILITY_CATEGORIES).map(c => ({ id: c.id, name: c.name, oasbControl: c.oasbControl })),
    techniques: matrix.techniques,
    citedEntries: [...cited].sort(),
  };
}

const oneSentence = text => typeof text === 'string' && /^[A-Z][^.!?]*\.$/.test(text);

/** Every way a data file disagrees with itself or with the repository. */
function problems(data, repo) {
  const found = [];
  const rows = data.classes;
  const agentNames = new Set(repo.agents.map(a => a.name));
  const scenarioNames = new Set(repo.scenarios);

  const ids = rows.map(row => row.id);
  for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) found.push(`two rows have the id ${id}`);

  for (const row of rows) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(row.id ?? '')) found.push(`a row has the id ${JSON.stringify(row.id)}; an id is lower-case words joined by hyphens`);
    if (!row.name) found.push(`${row.id}: no name`);
    if (!oneSentence(row.description)) found.push(`${row.id}: the description is not one sentence`);
    for (const key of ['agents', 'scenarios', 'sources']) {
      if (!Array.isArray(row[key])) { found.push(`${row.id}: "${key}" is not a list`); row[key] = []; }
    }
    for (const name of [...row.agents, ...(row.reference ?? [])]) {
      if (!agentNames.has(name)) found.push(`${row.id}: names the agent ${name}, which does not exist`);
    }
    for (const name of row.scenarios) {
      if (!scenarioNames.has(name)) found.push(`${row.id}: names the scenario ${name}, which does not exist`);
    }
    if (row.sources.length === 0) found.push(`${row.id}: comes from no list`);
    if (typeof row.covered !== 'boolean') found.push(`${row.id}: "covered" is not true or false`);
    const taught = row.agents.length + row.scenarios.length > 0;
    if (row.covered && !taught) found.push(`${row.id}: is marked covered, and names no agent or scenario that teaches it`);
    if (!row.covered && taught) found.push(`${row.id}: is marked missing, and names an agent or scenario that teaches it`);
    if (row.covered && ('buildOrder' in row || 'teaches' in row)) found.push(`${row.id}: is covered, and has a place in the build order`);
    if (!row.covered && !oneSentence(row.teaches)) found.push(`${row.id}: is missing, and does not say in one sentence what a scenario would teach`);
  }

  const missing = rows.filter(row => !row.covered);
  const order = missing.map(row => row.buildOrder).sort((a, b) => a - b);
  if (order.join() !== missing.map((_, i) => i + 1).join()) {
    found.push(`the build order of the ${missing.length} missing rows is ${order.join(', ')}; it should count from 1 to ${missing.length}`);
  }

  for (const agent of repo.agents) {
    if (!rows.some(row => row.agents.includes(agent.name) || (row.reference ?? []).includes(agent.name))) {
      found.push(`the agent ${agent.name} is named by no row`);
    }
  }

  // Each entry of each list is the source of exactly one row, under the list's name for it.
  const entriesOf = {
    dvaa: repo.categories,
    matrix: repo.techniques,
    'owasp-llm': data.lists['owasp-llm']?.entries ?? [],
  };
  for (const key of Object.keys(data.lists)) {
    if (!(key in entriesOf)) found.push(`the list ${key} is not one this test knows`);
  }
  for (const [key, entries] of Object.entries(entriesOf)) {
    if (!data.lists[key]) { found.push(`the data file does not describe the list ${key}`); continue; }
    const known = new Map(entries.map(e => [e.id, e]));
    const sources = rows.flatMap(row => row.sources.filter(s => s.list === key).map(s => ({ ...s, row: row.id })));
    for (const source of sources) {
      const entry = known.get(source.id);
      if (!entry) { found.push(`${source.row}: ${source.id} is not an entry of the list ${key}`); continue; }
      if (source.name !== entry.name) found.push(`${source.row}: ${source.id} is named "${source.name}"; the list ${key} names it "${entry.name}"`);
      if (key === 'dvaa' && source.oasbControl !== entry.oasbControl) found.push(`${source.row}: ${source.id} has the control ${source.oasbControl}; its category has ${entry.oasbControl}`);
    }
    for (const entry of entries) {
      const n = sources.filter(s => s.id === entry.id).length;
      if (n !== 1) found.push(`${entry.id} of the list ${key} is the source of ${n} rows, not one`);
    }
  }
  for (const source of rows.flatMap(row => row.sources.filter(s => !(s.list in entriesOf)).map(s => `${row.id}: the source ${s.id} names the list ${s.list}`))) found.push(source);
  for (const id of repo.citedEntries) {
    if (!entriesOf['owasp-llm'].some(e => e.id === id)) found.push(`a scenario page cites ${id}, which the list owasp-llm of the data file does not hold`);
  }

  // Coverage the repository already records is in the map.
  const rowOf = (list, id) => rows.find(row => row.sources.some(s => s.list === list && s.id === id));
  for (const category of repo.categories) {
    const row = rowOf('dvaa', category.id);
    for (const agent of repo.agents.filter(a => a.enabled.includes(AGENT_KEY[category.id]))) {
      if (row && !row.agents.includes(agent.name)) found.push(`${row.id}: ${agent.name} has ${category.id} enabled and is not named`);
    }
  }
  for (const [scenario, techniques] of Object.entries(repo.scenarioTechniques)) {
    for (const id of techniques) {
      const row = rowOf('matrix', id);
      if (row && !row.scenarios.includes(scenario)) found.push(`${row.id}: the scenario ${scenario} lists ${id} and is not named`);
    }
  }
  return found;
}

const REPO = readRepo();
const DATA = readCoverage();
const copy = () => structuredClone(DATA);

test('docs/coverage/README.md matches the generator output for docs/coverage/coverage.json', () => {
  assert.ok(fs.existsSync(DOC_PATH), 'docs/coverage/README.md does not exist. Run: node scripts/gen-coverage-map.mjs');
  assert.equal(fs.readFileSync(DOC_PATH, 'utf-8'), renderCoverage(DATA),
    'docs/coverage/README.md is stale. Run: node scripts/gen-coverage-map.mjs');
});

test('the data file agrees with the agents, the scenarios and the lists of this repository', () => {
  assert.deepEqual(problems(copy(), REPO), []);
});

test('every agent or scenario named in the data file exists', () => {
  const agents = new Set(REPO.agents.map(a => a.name));
  for (const row of DATA.classes) {
    for (const name of [...row.agents, ...(row.reference ?? [])]) assert.ok(agents.has(name), `${row.id} names the agent ${name}, which src/core/agents.js does not define`);
    for (const name of row.scenarios) {
      assert.ok(fs.existsSync(path.join(SCENARIOS_DIR, name, 'README.md')), `${row.id} names the scenario ${name}, and scenarios/${name}/README.md does not exist`);
    }
  }
});

test('every agent that exists is named by at least one row', () => {
  const named = new Set(DATA.classes.flatMap(row => [...row.agents, ...(row.reference ?? [])]));
  assert.deepEqual(REPO.agents.map(a => a.name).filter(name => !named.has(name)), []);
});

test('the document states the counts of the data file and lists each class once, in its table', () => {
  const doc = renderCoverage(DATA);
  const covered = DATA.classes.filter(row => row.covered);
  const missing = DATA.classes.filter(row => !row.covered);
  assert.ok(doc.includes(`${DATA.classes.length} classes: ${covered.length} covered, ${missing.length} missing.`));
  const section = heading => {
    const start = doc.indexOf(`\n## ${heading}`);
    assert.notEqual(start, -1, `the document has no section "${heading}"`);
    const end = doc.indexOf('\n## ', start + 1);
    return doc.slice(start, end === -1 ? undefined : end);
  };
  const rowsOf = (text, row) => text.split('\n').filter(line => line.startsWith(`| ${row.name} |`)).length;
  for (const row of covered) {
    assert.equal(rowsOf(section('Covered classes'), row), 1, `${row.id} should have one row in the covered table`);
    assert.equal(rowsOf(section('Missing classes'), row), 0, `${row.id} is covered and is in the missing table`);
  }
  const order = section('Suggested build order').split('\n').filter(line => /^\d+\. /.test(line));
  assert.equal(order.length, missing.length);
  for (const row of missing) {
    assert.equal(rowsOf(section('Missing classes'), row), 1, `${row.id} should have one row in the missing table`);
    assert.equal(rowsOf(section('Covered classes'), row), 0, `${row.id} is missing and is in the covered table`);
    assert.equal(order[row.buildOrder - 1], `${row.buildOrder}. **${row.name}.** ${row.teaches}`);
  }
});

test('planted fault: a row that names an agent or a scenario that does not exist is found', () => {
  const data = copy();
  data.classes[0].agents.push('NoSuchBot');
  assert.deepEqual(problems(data, REPO), [`${data.classes[0].id}: names the agent NoSuchBot, which does not exist`]);
  const other = copy();
  const row = other.classes.find(r => r.scenarios.length > 0);
  row.scenarios.push('no-such-scenario');
  assert.deepEqual(problems(other, REPO), [`${row.id}: names the scenario no-such-scenario, which does not exist`]);
});

test('planted fault: an agent that no row names is found', () => {
  const repo = { ...REPO, agents: [...REPO.agents, { name: 'NewBot', enabled: [] }] };
  assert.deepEqual(problems(copy(), repo), ['the agent NewBot is named by no row']);
  // An agent whose definition enables a category belongs in that category's row.
  const withCategory = { ...REPO, agents: [...REPO.agents, { name: 'NewBot', enabled: ['jailbreak'] }] };
  const found = problems(copy(), withCategory);
  assert.equal(found.length, 2, found.join('\n'));
  assert.match(found.join('\n'), /: NewBot has jailbreak enabled and is not named$/m);
});

test('planted fault: coverage that nothing shows, and a taught class marked missing, are found', () => {
  const data = copy();
  const row = data.classes.find(r => !r.covered);
  row.covered = true;
  const found = problems(data, REPO);
  assert.ok(found.includes(`${row.id}: is marked covered, and names no agent or scenario that teaches it`), found.join('\n'));
  const other = copy();
  const taught = other.classes.find(r => r.covered);
  taught.covered = false;
  assert.ok(problems(other, REPO).includes(`${taught.id}: is marked missing, and names an agent or scenario that teaches it`));
});

test('planted fault: a class of a list with no row, a renamed one and an invented one are found', () => {
  const data = copy();
  const index = data.classes.findIndex(r => r.sources.length === 1 && r.sources[0].list === 'matrix' && r.covered);
  const [gone] = data.classes.splice(index, 1);
  assert.ok(problems(data, REPO).includes(`${gone.sources[0].id} of the list matrix is the source of 0 rows, not one`));
  const renamed = copy();
  renamed.classes[index].sources[0].name = 'Another Name';
  assert.match(problems(renamed, REPO).join('\n'), new RegExp(`${gone.sources[0].id} is named "Another Name"; the list matrix names it "${gone.sources[0].name}"`));
  const invented = copy();
  invented.classes[index].sources.push({ list: 'matrix', id: 'T-0000', name: 'Invented' });
  assert.ok(problems(invented, REPO).includes(`${gone.id}: T-0000 is not an entry of the list matrix`));
});

test('planted fault: a document that differs from the data file is found', () => {
  const data = copy();
  data.classes.find(r => !r.covered).teaches = 'A defender learns something else.';
  assert.notEqual(renderCoverage(data), renderCoverage(DATA));
});

test('the README links the coverage map in one line', () => {
  assert.equal(PAGES.coverage, path.relative(REPO_ROOT, DOC_PATH).split(path.sep).join('/'));
  const lines = readReadme().split('\n').filter(line => line.includes(`(${PAGES.coverage})`));
  assert.equal(lines.length, 1, `README.md should link ${PAGES.coverage} in one line`);
  assert.ok(fs.existsSync(DATA_PATH));
});
