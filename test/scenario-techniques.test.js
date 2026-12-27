/**
 * The technique ids a scenario names are data, and the label beside an id is
 * the name the threat matrix gives that id.
 *
 * - test-support/matrix-techniques.json holds the id and name of every
 *   technique in the AI Agent Threat Matrix, copied from matrix.json at the
 *   commit the file names. Nothing here fetches it: the test reads the copy.
 * - scenarios/<name>/techniques.json is the ordered list of ids of that
 *   scenario's attack chain.
 *
 * For every scenario this fails when:
 *   1. an id in techniques.json is not in the vendored list;
 *   2. the README writes `T-NNNN (label)` with a label that is not the matrix
 *      name of that id;
 *   3. the README's "ATM Techniques" line, or the ids of its numbered attack
 *      chain steps, differ from techniques.json;
 *   4. a file of the scenario mentions an id that techniques.json does not list.
 *
 * The same lists feed the Techniques column of docs/scenarios/README.md and
 * the attack chain table in docs/infrastructure-scenarios.md (it was in the
 * root README before that section moved), and both are compared here.
 *
 * To refresh the vendored copy, take matrix.json at a newer commit of the
 * repository named in `source`, rewrite `commit`, `sha256` (of matrix.json),
 * `matrixVersion`, `techniques` and `techniquesSha256`, and fix whatever this
 * test then reports.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderIndex } from '../scripts/gen-scenario-index.mjs';
import { PAGES } from '../test-support/readme-pages.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCENARIOS_DIR = path.join(REPO_ROOT, 'scenarios');
const MATRIX_PATH = path.join(REPO_ROOT, 'test-support', 'matrix-techniques.json');

const matrix = JSON.parse(fs.readFileSync(MATRIX_PATH, 'utf-8'));
const MATRIX_NAMES = new Map(matrix.techniques.map(t => [t.id, t.name]));

const ID = /^T-\d{4}$/;
const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');

/** Every `T-NNNN` in a text, in order of appearance. */
const idsIn = text => text.match(/\bT-\d{4}\b/g) ?? [];

/**
 * What is wrong with one scenario's technique data. An empty list means the
 * README, techniques.json and the matrix names agree.
 *
 * @param {object} s
 * @param {string} s.name        scenario directory name
 * @param {string} s.readme      text of the scenario's README.md
 * @param {unknown} s.techniques parsed techniques.json, or undefined when the scenario has none
 * @param {{file: string, text: string}[]} [s.files] the scenario's other text files
 * @param {Map<string, string>} names technique id to matrix name
 * @returns {string[]}
 */
function problems({ name, readme, techniques, files = [] }, names) {
  const found = [];
  const line = readme.match(/^\*\*ATM Techniques:\*\*[ \t]*(.*)$/m);
  // `T-NNNN (label)`, wherever the README writes one.
  const labelled = [...readme.matchAll(/\b(T-\d{4}) \(([^)]*)\)/g)].map(m => ({ id: m[1], label: m[2] }));
  // The numbered attack chain: "1. **T-NNNN (label):** ...".
  const steps = [...readme.matchAll(/^\d+\.\s+\*\*(T-\d{4})\b/gm)].map(m => m[1]);

  if (techniques === undefined) {
    if (idsIn(readme).length > 0) found.push(`${name}: README names technique ids but the scenario has no techniques.json`);
    for (const f of files) {
      if (idsIn(f.text).length > 0) found.push(`${name}: ${f.file} names technique ids but the scenario has no techniques.json`);
    }
    return found;
  }

  if (!Array.isArray(techniques) || techniques.length === 0 || !techniques.every(id => typeof id === 'string' && ID.test(id))) {
    return [`${name}: techniques.json must be a non-empty array of ids of the form T-NNNN`];
  }
  if (new Set(techniques).size !== techniques.length) found.push(`${name}: techniques.json lists an id twice`);
  for (const id of techniques) {
    if (!names.has(id)) found.push(`${name}: techniques.json lists ${id}, which is not a technique of the matrix`);
  }

  if (!line) {
    found.push(`${name}: README has no "**ATM Techniques:**" line`);
  } else {
    const listed = line[1].split(',').map(part => part.trim());
    if (listed.join(', ') !== techniques.join(', ')) {
      found.push(`${name}: README technique line is "${listed.join(', ')}" but techniques.json is "${techniques.join(', ')}"`);
    }
  }
  if (steps.length > 0 && steps.join(', ') !== techniques.join(', ')) {
    found.push(`${name}: README attack chain steps are "${steps.join(', ')}" but techniques.json is "${techniques.join(', ')}"`);
  }

  for (const { id, label } of labelled) {
    if (!names.has(id)) {
      found.push(`${name}: README labels ${id}, which is not a technique of the matrix`);
    } else if (label !== names.get(id)) {
      found.push(`${name}: README labels ${id} "${label}" but the matrix name is "${names.get(id)}"`);
    }
  }

  for (const id of new Set(idsIn(readme))) {
    if (!techniques.includes(id)) found.push(`${name}: README mentions ${id}, which techniques.json does not list`);
  }
  for (const f of files) {
    for (const id of new Set(idsIn(f.text))) {
      if (!techniques.includes(id)) found.push(`${name}: ${f.file} mentions ${id}, which techniques.json does not list`);
    }
  }
  return found;
}

/** Text files of a scenario besides its README and techniques.json. */
function otherFiles(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = path.relative(dir, full);
      if (rel === 'README.md' || rel === 'techniques.json') continue;
      const bytes = fs.readFileSync(full);
      if (bytes.subarray(0, 8000).includes(0)) continue; // not text
      out.push({ file: rel, text: bytes.toString('utf-8') });
    }
  };
  walk(dir);
  return out;
}

const scenarios = fs.readdirSync(SCENARIOS_DIR, { withFileTypes: true })
  .filter(e => e.isDirectory() && e.name !== 'examples')
  .map(e => {
    const dir = path.join(SCENARIOS_DIR, e.name);
    const techniquesPath = path.join(dir, 'techniques.json');
    return {
      name: e.name,
      readme: fs.readFileSync(path.join(dir, 'README.md'), 'utf-8'),
      techniques: fs.existsSync(techniquesPath) ? JSON.parse(fs.readFileSync(techniquesPath, 'utf-8')) : undefined,
      files: otherFiles(dir),
    };
  });
const withTechniques = scenarios.filter(s => s.techniques !== undefined);

test('the vendored matrix list names its source and is the list that was copied', () => {
  assert.match(matrix.source, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/, 'source is a repository address');
  assert.equal(typeof matrix.path, 'string');
  assert.match(matrix.commit, /^[0-9a-f]{40}$/, 'commit is a full commit id');
  assert.match(matrix.sha256, /^[0-9a-f]{64}$/, 'sha256 of the source file');
  assert.ok(Array.isArray(matrix.techniques) && matrix.techniques.length > 0, 'techniques is a non-empty array');
  for (const t of matrix.techniques) {
    assert.deepEqual(Object.keys(t), ['id', 'name'], `an entry holds an id and a name only: ${JSON.stringify(t)}`);
    assert.match(t.id, ID, `malformed id ${JSON.stringify(t.id)}`);
    assert.ok(typeof t.name === 'string' && t.name.trim() === t.name && t.name.length > 0, `${t.id}: name is empty or padded`);
  }
  const ids = matrix.techniques.map(t => t.id);
  assert.equal(new Set(ids).size, ids.length, 'an id appears twice');
  assert.deepEqual(ids, [...ids].sort(), 'entries are sorted by id');
  // A name edited by hand no longer matches the hash taken when the list was copied.
  assert.equal(sha256(JSON.stringify(matrix.techniques)), matrix.techniquesSha256,
    'techniques differs from the list techniquesSha256 was taken from');
});

test('at least the six attack chain scenarios carry a techniques.json', () => {
  const names = withTechniques.map(s => s.name);
  for (const expected of [
    'agent-thresh-01',
    'atc-forgery-attack',
    'behavioral-drift-to-exfil',
    'prompt-to-lateral-movement',
    'rag-poison-to-impersonation',
    'supply-chain-to-rce',
  ]) {
    assert.ok(names.includes(expected), `${expected} has no techniques.json`);
  }
});

test('every scenario: ids are in the matrix, README labels are the matrix names, README and techniques.json agree', () => {
  const found = scenarios.flatMap(s => problems(s, MATRIX_NAMES));
  assert.deepEqual(found, [], `${found.length} problem(s):\n${found.join('\n')}`);
});

test('the check reports each kind of mismatch', () => {
  const names = new Map([['T-0001', 'First Name'], ['T-0002', 'Second Name']]);
  const readme = [
    '# Sample',
    '',
    '**ATM Techniques:** T-0001, T-0002',
    '',
    '1. **T-0001 (First Name):** one.',
    '',
    '2. **T-0002 (Second Name):** two.',
    '',
  ].join('\n');
  const good = { name: 'sample', readme, techniques: ['T-0001', 'T-0002'], files: [{ file: 'vulnerable/a.js', text: '// step (T-0002)' }] };
  assert.deepEqual(problems(good, names), [], 'a consistent scenario has no problem');

  const only = (scenario, pattern, why) => {
    const found = problems(scenario, names);
    assert.ok(found.length > 0 && found.every(p => pattern.test(p)), `${why}: ${JSON.stringify(found)}`);
  };
  only({ ...good, readme: readme.replaceAll('T-0002', 'T-0009'), techniques: ['T-0001', 'T-0009'], files: [] },
    /T-0009, which is not a technique of the matrix/, 'an id that is not in the matrix');
  only({ ...good, readme: readme.replace('(Second Name)', '(Some Other Name)') },
    /labels T-0002 "Some Other Name" but the matrix name is "Second Name"/, 'a label that is not the matrix name');
  only({ ...good, readme: readme.replace('(Second Name)', '(second name)') },
    /labels T-0002 "second name"/, 'a label in another letter case');
  only({ ...good, techniques: ['T-0002', 'T-0001'] },
    /README (technique line|attack chain steps) (is|are) "T-0001, T-0002" but techniques\.json is "T-0002, T-0001"/, 'another order');
  only({ ...good, readme: readme.replace('**ATM Techniques:** T-0001, T-0002', '**ATM Techniques:** T-0001') },
    /README technique line is "T-0001" but techniques\.json is "T-0001, T-0002"/, 'a README line that lists fewer ids');
  only({ ...good, files: [{ file: 'vulnerable/a.js', text: '// step (T-0001) then (T-0003)' }] },
    /vulnerable\/a\.js mentions T-0003, which techniques\.json does not list/, 'a code comment with an unlisted id');
  only({ ...good, techniques: undefined, files: [] },
    /README names technique ids but the scenario has no techniques\.json/, 'a README with ids and no data file');
  only({ ...good, techniques: ['T-1', 7] },
    /must be a non-empty array of ids/, 'a malformed list');
});

test('the generated index shows each scenario\'s techniques in its row', () => {
  const rows = renderIndex().split('\n');
  for (const s of scenarios) {
    const row = rows.find(line => line.startsWith(`| \`${s.name}\` |`));
    assert.ok(row, `${s.name} has no row in the index`);
    const want = s.techniques === undefined ? '-' : s.techniques.join(', ');
    assert.ok(row.split(' | ').includes(want), `${s.name}: row should hold the cell "${want}": ${row}`);
  }
});

test('the attack chain table in docs/infrastructure-scenarios.md lists the ids of techniques.json', () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, PAGES.scenarios), 'utf-8').replaceAll('&#8209;', '-');
  let compared = 0;
  for (const s of withTechniques) {
    const row = readme.split('\n').find(line => line.startsWith(`| ${s.name} |`));
    if (!row) continue;
    assert.deepEqual(idsIn(row), s.techniques, `${PAGES.scenarios} row for ${s.name}`);
    compared += 1;
  }
  assert.ok(compared > 0, 'no row of the table was compared');
});
