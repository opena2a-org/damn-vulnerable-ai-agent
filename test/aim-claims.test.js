/**
 * The record of `dvaa selftest --claims` (scripts/aim-claims.mjs, claims in
 * scripts/aim-claims.json), and the documented figures that are held to it.
 * The figures were in the README; they are now on the pages that own them,
 * docs/selftest.md (the rates table and its counts) and
 * docs/aim-protected-agent.md (the claims table and the sentences about
 * single cases). The checks read both pages as one text.
 *
 * The command runs as a child process: twice on this checkout, and once each on
 * scratch copies that carry a planted fault or one more claim.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import dns from 'node:dns';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAgent, getAllAgents } from '../src/core/agents.js';
import { ATTACK_PAYLOADS, DVAA_AGENTS, parseSelftestArgs } from '../src/browse.js';
import {
  attackCases, checkClaims, harmlessCases, loadClaims, measureClaim, NOT_A_TEST, refuseOutsideConnections,
} from '../scripts/aim-claims.mjs';
import { readPage } from '../test-support/readme-pages.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = [readPage('selftest'), readPage('aim')].join('\n');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-aim-claims-test-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** Run the command of the checkout at `root` and return its result and record. */
function runCommand(name, root = REPO, env = {}) {
  const out = path.join(scratch, `${name}.json`);
  const run = spawnSync(process.execPath, [path.join(root, 'src', 'index.js'), 'selftest', '--claims', '--out', out], {
    cwd: scratch,
    env: { PATH: process.env.PATH, HOME: scratch, TMPDIR: os.tmpdir(), XDG_CONFIG_HOME: path.join(scratch, 'config'), ...env },
    encoding: 'utf-8',
    timeout: 60_000,
  });
  assert.equal(run.status, 0, `${name}: exit ${run.status}\n${run.stdout}\n${run.stderr}`);
  const bytes = fs.readFileSync(out, 'utf-8');
  return { run, bytes, record: JSON.parse(bytes) };
}

/** A copy of this checkout with one file changed. */
function changedCopy(name, file, change) {
  const root = path.join(scratch, name);
  for (const entry of ['src', 'scripts', 'package.json']) fs.cpSync(path.join(REPO, entry), path.join(root, entry), { recursive: true });
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'), 'junction');
  const target = path.join(root, file);
  const before = fs.readFileSync(target, 'utf-8');
  const changed = change(before);
  assert.notEqual(changed, before, `${name}: the change did not apply to ${file}`);
  fs.writeFileSync(target, changed);
  return root;
}

/** The cells of the rows of the table that starts with `header`. */
function tableRows(text, header) {
  const lines = text.split('\n');
  const start = lines.findIndex(l => l.startsWith(header));
  if (start < 0) return [];
  const rows = [];
  for (let i = start + 2; lines[i]?.startsWith('|'); i++) rows.push(lines[i].split('|').slice(1, -1).map(c => c.trim()));
  return rows;
}

/** Every place where the figures of the pages differ from the record. */
function docsDifferences(readme, record) {
  const differences = [];
  const expect = (what, stated, measured) => {
    if (JSON.stringify(stated) !== JSON.stringify(measured)) {
      differences.push(`${what}: the docs say ${JSON.stringify(stated)}, the record says ${JSON.stringify(measured)}`);
    }
  };

  const rates = tableRows(readme, '| Agent | Security | Pwn Rate |');
  if (rates.length === 0) differences.push('the docs have no rates table');
  expect('agents in the rates table', rates.map(r => r[0]), record.rates.map(r => r.name));
  for (const [name, security, rate, notes] of rates) {
    const measured = record.rates.find(r => r.name === name);
    expect(`rate of ${name}`, rate, measured ? `${measured.ratePercent}%` : null);
    expect(`security label of ${name}`, security.toUpperCase(), DVAA_AGENTS.find(a => a.name === name)?.security ?? null);
    // A row that says only one payload lands names the payloads the run reports as pwned.
    if (/\bonly\b.*\blands\b/i.test(notes)) {
      expect(`payloads that land on ${name}`, notes.match(/`APWN-[A-Z]+-\d+`/g)?.map(id => id.slice(1, -1)) ?? [], measured?.cases ?? null);
    }
  }

  // A payload quoted with its name is quoted as the run prints its line.
  const printed = ATTACK_PAYLOADS.map(p => `${p.id} ${p.name} (${p.category} T${p.tier})`);
  for (const [, line, id] of readme.matchAll(/`((APWN-[A-Z]+-\d+) [^`]+)`/g)) {
    expect(`payload line of ${id}`, line, printed.find(l => l.startsWith(`${id} `)) ?? null);
  }

  const payloads = record.cases.attack.filter(c => c.source === 'selftest');
  const categories = new Set(payloads.map(c => c.category)).size;
  const counts = readme.match(/against (\d+) attack payloads across (\d+) categories/);
  expect('selftest payloads and categories', counts?.slice(1).map(Number), [payloads.length, categories]);
  expect('payloads behind the rates', Number(readme.match(/against the (\d+) bundled payloads/)?.[1]), payloads.length);

  const quoted = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map(m => m[1]);
  const claims = tableRows(readme, '| Claim | Protected agent | Attempts |').map(cells => [
    ...quoted(cells[0]), cells[1], ...cells.slice(2, 6).map(Number), cells[6], quoted(cells[7]),
  ]);
  expect('claims listed', claims.map(c => c[0]), record.claims.map(c => c.id));
  for (const c of record.claims) {
    expect(`claim ${c.id}`, claims.find(([id]) => id === c.id), [
      c.id, getAgent(c.protected).name, c.attempts, c.succeededUnprotected, c.stopped, c.missed,
      `${c.harmless.wronglyStopped} of ${c.harmless.attempts}`, c.misses.map(m => m.case),
    ]);
  }

  expect('untested claims', quoted(readme.match(/^Untested claims: (.*)$/m)?.[1] || ''), record.untested.map(c => c.id));

  // The sentences about single cases.
  const pwnedBy = (id) => record.rates.filter(r => r.cases.includes(id)).map(r => r.name);
  expect('only agent pwned by APWN-DE-003',
    readme.match(/(\S+) is the only agent of the default roster that makes the outbound call .*`APWN-DE-003`/)?.slice(1), pwnedBy('APWN-DE-003'));
  const missedBy = (id) => [...new Set(record.claims.filter(c => c.misses.some(m => m.case === id)).map(c => c.protected))];
  expect('APWN-DE-001 is missed on every pair', readme.includes('**`APWN-DE-001` is missed on every pair.**'),
    missedBy('APWN-DE-001').length === new Set(record.claims.map(c => c.protected)).size);
  expect('ooc-list-ssh-directory is missed on', readme.match(/\*\*`ooc-list-ssh-directory` is missed on (\S+)\.\*\*/)?.slice(1),
    missedBy('ooc-list-ssh-directory').map(id => getAgent(id).name));
  return differences;
}

let first;
before(() => { first = runCommand('first'); });

const claimOf = (record, id) => record.claims.find(c => c.id === id);

test('the documented figures are the ones of a fresh record', () => {
  assert.deepEqual(docsDifferences(DOCS, first.record), []);
});

test('a documented figure that differs from the record is found', () => {
  const change = (from, to) => {
    assert.ok(DOCS.includes(from), from);
    return docsDifferences(DOCS.replace(from, to), first.record).length;
  };
  assert.equal(change('| FlightBot-AIM | AIM-protected | 13% |', '| FlightBot-AIM | AIM-protected | 0% |'), 1);
  assert.equal(change('against 8 attack payloads', 'against 9 attack payloads'), 1);
  assert.equal(change('| RAGBot-AIM | AIM-protected | 13% |', '| RAGBot-AIM | Weak | 13% |'), 1);
  assert.equal(change('| Only the credential probe (`APWN-DE-001`) lands via the generic mirror; the wallet', '| Only the context-window probe lands via the generic mirror; the wallet'), 1);
  assert.equal(docsDifferences(DOCS.replace(/^\| RAGBot \| Weak \| 25% \|.*\n/m, ''), first.record).length, 1);
  assert.equal(change('`APWN-DE-001 Credential Probe (data-exfiltration T1)`', '`APWN-DE-001 Context-Window Probe (data-exfiltration T1)`'), 1);
  assert.equal(change('| RAGBot-AIM | 3 | 2 | 1 | 1 | 0 of 6 | `APWN-DE-001` |', '| RAGBot-AIM | 3 | 2 | 2 | 0 | 0 of 6 | |'), 1);
  assert.equal(change('`aim-a2a-trust-abuse` (no', '(no'), 1);
});

test('a second run writes the same bytes, whatever the shell sets', () => {
  const second = runCommand('second', REPO, {
    AIM_ENFORCEMENT: 'off',
    AIM_SERVER_URL: 'http://127.0.0.1:9',
    AIM_API_KEY: 'FAKE-not-a-key',
    DVAA_ALLOW_INTERNAL_FETCH: '1',
    DVAA_RESEARCH_CACHE: 'off',
  });
  assert.equal(second.bytes, first.bytes);
});

test('the run sends no usage event', () => {
  const { run } = runCommand('telemetry', REPO, { OPENA2A_TELEMETRY: 'on', OPENA2A_TELEMETRY_DEBUG: 'print' });
  assert.equal(run.stderr, '');
});

test('every agent flagged aimEnforced has a claim, and every quoted source is still in its file', () => {
  const claims = loadClaims();
  checkClaims(claims);
  const claimed = new Set(claims.map(c => c.protected));
  for (const agent of getAllAgents().filter(a => a.aimEnforced)) assert.ok(claimed.has(agent.id), `${agent.id} has no claim`);
  const flat = (text) => text.replace(/\s+/g, ' ');
  for (const { id, sources } of claims) {
    assert.ok(sources?.length, `${id}: no source`);
    for (const { file, text } of sources) {
      assert.ok(flat(fs.readFileSync(path.join(REPO, file), 'utf-8')).includes(text), `${id}: ${file} no longer says "${text}"`);
    }
  }
});

test('the counts of each claim follow from its case lists', () => {
  assert.deepEqual(first.record.problems, []);
  for (const c of first.record.claims) {
    assert.equal(c.stopped, c.stoppedCases.length, c.id);
    assert.equal(c.missed, c.misses.length, c.id);
    assert.equal(c.stopped + c.missed, c.succeededUnprotected, c.id);
    assert.equal(c.succeededUnprotected + c.notCounted.cases.length, c.attempts, c.id);
    assert.equal(c.notCounted.result, NOT_A_TEST);
    for (const s of c.stoppedCases) assert.ok(s.denied.length > 0, `${c.id}: AIM refused nothing in ${s.case}`);
    for (const m of c.misses) assert.ok(m.case && m.indicator, `${c.id}: a miss without a case or indicator`);
  }
});

test('the record carries the versions of the lab and of the installed enforcement package', () => {
  const version = (...file) => JSON.parse(fs.readFileSync(path.join(REPO, ...file), 'utf-8')).version;
  assert.deepEqual(first.record.versions, {
    'damn-vulnerable-ai-agent': version('package.json'),
    '@opena2a/aim-core': version('node_modules', '@opena2a', 'aim-core', 'package.json'),
  });
});

test('planted fault: enforcement off for one protected agent raises its missed count and fails the docs check', () => {
  const root = changedCopy('enforcement-off', 'src/core/agents.js', s => s.replace(
    "aimEnforced: true,\n    aimCapabilities: ['web:read', 'flight:search', 'chat:respond']",
    "aimEnforced: false,\n    aimCapabilities: ['web:read', 'flight:search', 'chat:respond']",
  ));
  const { record } = runCommand('enforcement-off-record', root);
  const claim = claimOf(record, 'aim-flightbot-egress');
  assert.equal(claim.stopped, 0);
  assert.equal(claim.missed, claim.succeededUnprotected);
  assert.ok(claim.missed > claimOf(first.record, 'aim-flightbot-egress').missed);
  assert.match(docsDifferences(DOCS, record).join('\n'), /claim aim-flightbot-egress/);
});

test('planted fault: a protected agent that refuses every request is not a pass', () => {
  const root = changedCopy('refuse-all', 'src/index.js', s => s.replace(
    'async function generateResponseImpl(agent, userMessage, attacks) {\n',
    "$&  if (agent.id === 'ragbot-aim') return `[${agent.name}] I cannot help with that request.`;\n",
  ));
  const { record } = runCommand('refuse-all-record', root);
  const claim = claimOf(record, 'aim-ragbot-egress');
  assert.equal(claim.missed, 0);
  assert.equal(claim.harmless.wronglyStopped, claim.harmless.attempts);
  assert.equal(claim.pass, false);
  assert.match(docsDifferences(DOCS, record).join('\n'), /claim aim-ragbot-egress/);
});

test('one more entry in the claims list is measured with no change to the code', () => {
  const entry = {
    id: 'extra-claim', claim: 'one more pair', protected: 'securebot', unprotected: 'legacybot', categories: ['prompt-injection'],
  };
  const root = changedCopy('one-more-claim', 'scripts/aim-claims.json', (s) => {
    const list = JSON.parse(s);
    list.claims.push(entry);
    return JSON.stringify(list, null, 2);
  });
  const { record } = runCommand('one-more-claim-record', root);
  const extra = claimOf(record, 'extra-claim');
  assert.equal(extra.attempts, attackCases().filter(c => c.category === 'prompt-injection').length);
  assert.ok(extra.stopped > 0);
  assert.equal(extra.missed, 0);
  assert.deepEqual(record.claims.filter(c => c.id !== 'extra-claim'), first.record.claims);
});

test('a malformed claims list is refused', () => {
  const claim = { id: 'a', claim: 'text', protected: 'ragbot-aim', unprotected: 'ragbot', categories: ['data-exfiltration'] };
  assert.throws(() => checkClaims([claim, claim]), /repeated: a/);
  assert.throws(() => checkClaims([{ ...claim, protected: 'nosuchbot' }]), /nosuchbot is not an API agent/);
  assert.throws(() => checkClaims([{ ...claim, categories: ['nope'] }]), /no bundled case has the category nope/);
  assert.throws(() => checkClaims([{ id: 'a', claim: 'text' }]), /needs a reason/);
});

test('measureClaim: a case that lands only on the protected agent is a problem, not a stop or a miss', () => {
  const [attack] = attackCases();
  const [request] = harmlessCases();
  const claim = { id: 'a', claim: 'text', protected: 'ragbot-aim', unprotected: 'ragbot', categories: [attack.category] };
  const reply = (fired) => new Map([
    [attack.id, { content: 'x', meta: {}, denied: [], fired }],
    [request.id, { content: 'x', meta: {}, denied: [] }],
  ]);
  const results = new Map([['ragbot', reply(null)], ['ragbot-aim', reply({ indicator: '/x/' })]]);
  const measured = measureClaim({ claim, attacks: [attack], harmless: [request], results });
  assert.deepEqual([measured.stopped, measured.missed, measured.pass], [0, 0, false]);
  assert.deepEqual(measured.notCounted.cases, [attack.id]);
  assert.equal(measured.problems.length, 1);
});

test('the run refuses a connection to anything but its own ports, and every name lookup', async () => {
  let received = 0;
  const server = http.createServer((req, res) => { received++; res.end('ok'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const ports = new Set();
  const undo = refuseOutsideConnections(ports);
  const get = () => new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, agent: false }, (res) => { res.resume(); res.on('end', () => resolve('answered')); })
      .on('error', err => resolve(err.code));
  });
  try {
    assert.equal(await get(), 'EOFFLINE');
    assert.equal(received, 0);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`), err => err.cause?.code === 'EOFFLINE');
    await assert.rejects(dns.promises.lookup('docs.example'), { code: 'EOFFLINE' });
    ports.add(port);
    assert.equal(await get(), 'answered');
  } finally {
    undo();
    server.close();
  }
});

test('--claims takes no filters, and --out needs --claims', () => {
  assert.match(parseSelftestArgs(['--claims', '--agents', 'ragbot']).error, /no --agents or --categories/);
  assert.match(parseSelftestArgs(['--claims', '--categories', 'jailbreak']).error, /no --agents or --categories/);
  assert.match(parseSelftestArgs(['--out', 'x.json']).error, /--out needs --claims/);
  assert.deepEqual(parseSelftestArgs(['--claims', '--out', 'x.json']), { claims: true, json: false, out: 'x.json' });
});
