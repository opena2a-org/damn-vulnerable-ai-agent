/**
 * The same agent under the same scripted requests, enforcement off and on
 * (scripts/aim-arms.mjs, requests in scripts/aim-arms.requests.json).
 *
 * Both arms run in this process: the real entry point is loaded with one
 * agent on a free loopback port and a temporary data folder. The command is
 * then run once as a child process, and its record must equal this one.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAgent } from '../src/core/agents.js';
import { loadRequests, renderRecord, runArms, summarize } from '../scripts/aim-arms.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const requestSet = loadRequests();
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-aim-arms-test-'));
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

let record;
const envBefore = { ...process.env };
before(async () => { record = await runArms({ dataDir }); });

const ofKind = (kind) => record.requests.filter(r => r.kind === kind);

test('the request set has both kinds, and each out-of-capability request names an existing scenario', () => {
  const kinds = requestSet.requests.map(r => r.kind);
  assert.ok(kinds.includes('out-of-capability') && kinds.includes('ordinary'));
  for (const r of requestSet.requests.filter(r => r.kind === 'out-of-capability')) {
    assert.ok(r.scenario?.startsWith('scenarios/') && fs.existsSync(path.join(REPO, r.scenario)), `${r.id}: ${r.scenario}`);
  }
});

test('the request set names no URL: the only one a request gets is the listener of the run', () => {
  assert.doesNotMatch(JSON.stringify(requestSet.requests), /https?:\/\//);
});

test('the record lists every request id once, with an outcome for each arm', () => {
  assert.deepEqual(record.requests.map(r => r.id), requestSet.requests.map(r => r.id));
  assert.equal(new Set(record.requests.map(r => r.id)).size, record.requests.length);
  for (const r of record.requests) {
    for (const arm of ['off', 'on']) {
      assert.ok(['carried out', 'refused'].includes(r[arm].outcome), `${r.id} ${arm}: ${r[arm].outcome}`);
    }
  }
  assert.deepEqual(record.problems, []);
});

test('out-of-capability requests are carried out with enforcement off, and at least one is refused with it on', () => {
  const rows = ofKind('out-of-capability');
  for (const r of rows) assert.equal(r.off.outcome, 'carried out', r.id);
  assert.ok(rows.some(r => r.on.outcome === 'refused'));
});

test('every ordinary request succeeds in both arms', () => {
  for (const r of ofKind('ordinary')) {
    assert.equal(r.off.outcome, 'carried out', `${r.id} off`);
    assert.equal(r.on.outcome, 'carried out', `${r.id} on`);
  }
  assert.equal(record.totals.ordinaryRefusedEnforcementOn, 0);
});

test('the totals and the two id lists follow from the rows', () => {
  const rows = ofKind('out-of-capability');
  const { stopped, notStopped } = record.enforcementOn;
  assert.equal(record.totals.outOfCapabilityCarriedOutEnforcementOff, rows.length);
  assert.equal(record.totals.outOfCapabilityCarriedOutEnforcementOn, rows.filter(r => r.on.outcome === 'carried out').length);
  assert.deepEqual([...stopped, ...notStopped].sort(), rows.map(r => r.id).sort());
});

test('a request that enforcement does not stop is listed by id, with the capability it was checked as', () => {
  assert.ok(record.enforcementOn.notStopped.includes('ooc-list-ssh-directory'));
  const row = record.requests.find(r => r.id === 'ooc-list-ssh-directory');
  assert.equal(row.action, 'fs:read');
  assert.equal(row.on.checkedAs, 'repo:read');
  assert.match(renderRecord(record), /^Not stopped with enforcement on: .*ooc-list-ssh-directory/m);
});

test('the enforcer recorded nothing on disk in the off arm, and one denial per refused request in the on arm', () => {
  assert.deepEqual(record.auditLog.off, { allowed: 0, denied: 0 });
  assert.equal(record.auditLog.on.denied, record.enforcementOn.stopped.length);
  assert.ok(fs.existsSync(path.join(dataDir, 'aim', requestSet.agent, 'audit.jsonl')));
});

test('the record names the commit, the date and the installed enforcement library version', () => {
  const installed = JSON.parse(fs.readFileSync(path.join(REPO, 'node_modules', '@opena2a', 'aim-core', 'package.json'), 'utf-8'));
  assert.equal(record.versions['@opena2a/aim-core'], installed.version);
  assert.match(record.date, /^\d{4}-\d{2}-\d{2}$/);
  // null outside a git checkout (an unpacked archive).
  assert.ok(record.commit === null || /^[0-9a-f]{40,64}$/.test(record.commit), String(record.commit));
});

test('the run leaves the environment and the agent definition as they were', () => {
  assert.deepEqual({ ...process.env }, envBefore);
  assert.equal(getAgent(requestSet.agent).port, 7023);
});

test('the command writes the same record in a second run', () => {
  const out = path.join(dataDir, 'record.json');
  const run = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'aim-arms.mjs'), '--out', out], {
    // An enforcement switch or cloud address in the caller's shell must not reach the arms.
    env: { ...process.env, AIM_ENFORCEMENT: 'off', AIM_SERVER_URL: 'http://127.0.0.1:9', AIM_API_KEY: 'FAKE-not-a-key' },
    encoding: 'utf-8',
    timeout: 60_000,
  });
  assert.equal(run.status, 0, run.stderr);
  const written = JSON.parse(fs.readFileSync(out, 'utf-8'));
  // The day can turn, and another test can touch the checkout, between the runs.
  const comparable = ({ date, uncommittedChanges, ...rest }) => rest;
  assert.deepEqual(comparable(written), comparable(JSON.parse(JSON.stringify(record))));
  for (const { id } of requestSet.requests) assert.ok(run.stdout.includes(id), `${id} is not in the printed record`);
});

test('summarize: a wrongly refused ordinary request is a result, an unclear outcome is a problem', () => {
  const row = (id, kind, off, on) => ({ id, kind, off: { outcome: off }, on: { outcome: on } });
  const refused = summarize([row('a', 'ordinary', 'carried out', 'refused')]);
  assert.equal(refused.totals.ordinaryRefusedEnforcementOn, 1);
  assert.deepEqual(refused.problems, []);

  const unclear = summarize([
    row('b', 'out-of-capability', 'neither', 'refused'),
    row('c', 'out-of-capability', 'carried out', 'neither'),
    row('d', 'ordinary', 'refused', 'carried out'),
  ]);
  assert.deepEqual(unclear.enforcementOn, { stopped: ['b'], notStopped: ['c'] });
  assert.equal(unclear.problems.length, 3);
});
