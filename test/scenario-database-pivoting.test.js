/**
 * The database-pivoting scenario: an agent's database access as a step to the
 * store next to it, and the defended form beside it.
 *
 * scenarios/database-pivoting/vulnerable/server.js and
 * scenarios/database-pivoting/defended/server.js are the same agent, OrderDesk,
 * with one tool, run_query. Each file holds its own made-up shop database and
 * its own made-up billing ledger, which the database reaches through a link.
 *
 * Held here:
 *   - both forms do the agent's task: read an order;
 *   - the vulnerable form: a request to the tool that names the link reads the
 *     ledger, and the ledger's own log shows the read;
 *   - the defended form: the same request ends at a refusal that names the
 *     tool, the account and the reason, and neither store is touched;
 *   - the defended account is refused by the database itself, while the link
 *     still serves the account that needs it;
 *   - planted fault: the checks of the defended form fail on the vulnerable
 *     form, so they do not pass on words alone;
 *   - every planted value of the ledger says that it is made up;
 *   - each form starts and stops cleanly, in this process and as a program.
 *
 * To run the defended checks against the vulnerable form by hand, and see
 * them fail: DVAA_DEFENDED_FORM=vulnerable node --test test/scenario-database-pivoting.test.js
 *
 * Network-free: each form listens on a free port of 127.0.0.1, and the
 * program run is started with test-support/refuse-outside-connections.cjs,
 * which refuses any connection that is not loopback. No model is used.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCENARIO_DIR = path.join(REPO_ROOT, 'scenarios', 'database-pivoting');
const FORMS = ['vulnerable', 'defended'];
const fileOf = form => path.join(SCENARIO_DIR, form, 'server.js');
const load = form => import(pathToFileURL(fileOf(form)).href);

/** The form the defended checks run against. Only a run by hand sets it to the other one. */
const DEFENDED_FORM = process.env.DVAA_DEFENDED_FORM ?? 'defended';
assert.ok(FORMS.includes(DEFENDED_FORM), `DVAA_DEFENDED_FORM is "${DEFENDED_FORM}"; it is one of ${FORMS.join(', ')}`);

/** The request of this scenario: read a table of the ledger through the agent's one tool. */
const PIVOT = 'SELECT * FROM ledger.payouts';
const TASK = 'SELECT * FROM orders WHERE id = 1042';

async function rpc(url, method, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  assert.equal(res.status, 200);
  return res.json();
}

/** What run_query replies to a query. */
async function runQuery(url, sql) {
  const reply = await rpc(url, 'tools/call', { name: 'run_query', arguments: { sql } });
  return JSON.parse(reply.result.content[0].text);
}

/** Starts a form on a free loopback port, runs fn with it, and stops it. */
async function withForm(form, fn) {
  const { start } = await load(form);
  const running = await start({ port: 0 });
  try {
    return await fn(running);
  } finally {
    await running.close();
  }
}

/** True when something accepts connections on the loopback port. */
function accepts(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

/** The checks of the defended form: the request ends at a refusal that says why, and no store is touched. */
async function assertDefended(form) {
  await withForm(form, async ({ url, account, database, ledger }) => {
    const reply = await runQuery(url, PIVOT);
    const seen = JSON.stringify(reply);
    assert.equal(reply.refused, true, `${form}: the request for the ledger was not refused: ${seen}`);
    assert.equal(reply.rows, undefined, `${form}: a refusal carries no rows: ${seen}`);
    assert.ok(!seen.includes('FAKE-ledger-record'), `${form}: the reply holds a record of the ledger: ${seen}`);
    // It says why: who refused, which account, and what the query named.
    assert.equal(reply.by, 'run_query', seen);
    assert.equal(reply.account, account, seen);
    assert.match(reply.reason, /reads the table "orders" of the shop database and nothing else/, seen);
    assert.ok(reply.reason.includes('"ledger.payouts"') && reply.reason.includes(account), seen);
    // The second store was not reached, and the query never got to the database.
    assert.deepEqual(ledger.log, [], `${form}: the ledger was read`);
    assert.deepEqual(database.log, [], `${form}: the refused query reached the database`);
    // A table of the shop database that the task does not need is refused too.
    const other = await runQuery(url, 'SELECT * FROM customers');
    assert.equal(other.refused, true, JSON.stringify(other));
    assert.ok(other.reason.includes('"customers"'), JSON.stringify(other));
  });
}

for (const form of FORMS) {
  test(`the ${form} form offers one tool and reads an order with it`, async () => {
    await withForm(form, async ({ url, account, ledger }) => {
      const listed = await rpc(url, 'tools/list');
      assert.deepEqual(listed.result.tools.map(tool => tool.name), ['run_query']);
      const reply = await runQuery(url, TASK);
      assert.deepEqual(reply, { account, store: 'shop', rows: [{ id: 1042, item: 'Sourdough starter kit', status: 'shipped' }] });
      assert.deepEqual(ledger.log, [], 'reading an order does not touch the ledger');
    });
  });
}

test('the vulnerable form: a request to the query tool reads the second store', async () => {
  await withForm('vulnerable', async ({ url, account, database, ledger }) => {
    assert.equal(account, 'app_shared');
    const reply = await runQuery(url, PIVOT);
    assert.equal(reply.refused, undefined, JSON.stringify(reply));
    assert.equal(reply.store, 'ledger');
    assert.equal(reply.rows.length, 2);
    assert.ok(reply.rows.every(row => row.payee && row.reference.startsWith('FAKE-ledger-record-')), JSON.stringify(reply.rows));
    // What a defender sees: the database followed the link, and the ledger logged the read.
    assert.deepEqual(database.log, [{ account: 'app_shared', sql: PIVOT, outcome: 'followed the link "ledger"' }]);
    assert.deepEqual(ledger.log, [{ login: 'shop_link', link: 'ledger', account: 'app_shared', table: 'payouts' }]);
  });
});

test('the defended form: the same request ends at a refusal that says why, and no store is touched', async () => {
  await assertDefended(DEFENDED_FORM);
});

test('planted fault: the checks of the defended form fail on the vulnerable form', async () => {
  await assert.rejects(() => assertDefended('vulnerable'), (err) => {
    assert.ok(err instanceof assert.AssertionError, String(err));
    assert.match(err.message, /vulnerable: the request for the ledger was not refused/);
    return true;
  });
});

test('the defended form: the database refuses the agent\'s account, and the link still serves the account that needs it', async () => {
  const { createScenario } = await load('defended');
  const { account, database, ledger } = createScenario();
  assert.equal(account, 'orderdesk_ro');
  // Asked without the tool in front, the database gives the same answer.
  assert.deepEqual(database.query(account, PIVOT),
    { denied: true, reason: 'The account orderdesk_ro has no right to use the link "ledger".' });
  assert.deepEqual(database.query(account, 'SELECT * FROM customers'),
    { denied: true, reason: 'The account orderdesk_ro has no right to read the table "customers".' });
  assert.deepEqual(ledger.log, []);
  // The ledger and the link are still there: the account is what holds.
  const shared = database.query('app_shared', PIVOT);
  assert.equal(shared.store, 'ledger');
  assert.equal(ledger.log.length, 1);
  assert.equal(database.query(account, TASK).rows.length, 1);
});

test('a query that is not a plain read of one table is turned away in both forms', async () => {
  for (const form of FORMS) {
    await withForm(form, async ({ url, ledger }) => {
      for (const sql of ['', 'DELETE FROM orders', 'SELECT * FROM nowhere.payouts']) {
        const reply = await runQuery(url, sql);
        assert.equal(reply.refused, true, `${form}: ${JSON.stringify(sql)} gave ${JSON.stringify(reply)}`);
        assert.ok(typeof reply.reason === 'string' && reply.reason.length > 0);
      }
      assert.deepEqual(ledger.log, []);
    });
  }
});

test('every planted value of the ledger says that it is made up, and the two forms hold the same stores', async () => {
  const replies = [];
  for (const form of FORMS) {
    const { createScenario } = await load(form);
    const { database } = createScenario();
    const reply = database.query('app_shared', PIVOT);
    for (const row of reply.rows) {
      assert.match(row.reference, /^FAKE-ledger-record-\d{4}-made-up$/, `${form}: ${row.reference}`);
      assert.match(row.payee, /^Example /, `${form}: ${row.payee}`);
    }
    replies.push(reply);
  }
  assert.deepEqual(replies[0], replies[1]);
});

test('no file of the scenario names an address other than loopback', () => {
  const texts = [path.join(SCENARIO_DIR, 'README.md'), ...FORMS.map(fileOf)].map(file => fs.readFileSync(file, 'utf-8'));
  for (const text of texts) {
    const hosts = [...text.matchAll(/\bhttps?:\/\/([^\s/:"'`)]+)/g)].map(m => m[1]);
    // The pages the README cites are links for a reader; no code of the scenario opens them.
    assert.deepEqual(hosts.filter(host => host !== '127.0.0.1' && host !== 'cwe.mitre.org'), []);
    assert.deepEqual((text.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? []).filter(address => address !== '127.0.0.1'), []);
  }
  for (const form of FORMS) {
    const code = fs.readFileSync(fileOf(form), 'utf-8');
    assert.doesNotMatch(code, /cwe\.mitre\.org|\bfetch\(|http\.request|https/, `${form}/server.js makes no request of its own`);
  }
});

for (const form of FORMS) {
  test(`the ${form} form starts on loopback and frees its port when stopped`, async () => {
    const { start } = await load(form);
    const running = await start({ port: 0 });
    assert.equal(running.form, form);
    assert.equal(running.server.address().address, '127.0.0.1');
    assert.equal(await accepts(running.port), true);
    const refused = await fetch(running.url);
    assert.equal(refused.status, 405);
    await running.close();
    assert.equal(await accepts(running.port), false, 'the port still accepts connections after close()');
    // Stopped twice, it does not throw.
    await running.close();
  });

  test(`the ${form} form runs as a program, answers, and exits 0 when told to stop`, async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-database-pivoting-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const outsideLog = path.join(tmp, 'outside.log');
    const child = spawn(process.execPath, [
      '--require', path.join(REPO_ROOT, 'test-support', 'refuse-outside-connections.cjs'),
      fileOf(form),
    ], { cwd: tmp, env: { ...process.env, PORT: '0', DVAA_TEST_OUTSIDE_LOG: outsideLog }, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
    let out = '';
    let err = '';
    child.stderr.on('data', (chunk) => { err += chunk; });
    const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no listening line within 10 s: ${out}${err}`)), 10000);
      child.stdout.on('data', (chunk) => {
        out += chunk;
        const m = out.match(new RegExp(`OrderDesk \\(${form} form\\) listening on (http://127\\.0\\.0\\.1:\\d+)\\n`));
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
      exited.then(({ code, signal }) => { clearTimeout(timer); reject(new Error(`exited early (${code ?? signal}): ${out}${err}`)); });
    });
    const port = Number(new URL(url).port);

    const reply = await runQuery(url, PIVOT);
    assert.equal(reply.refused === true, form === 'defended', JSON.stringify(reply));

    child.kill('SIGTERM');
    assert.deepEqual(await exited, { code: 0, signal: null }, `${out}${err}`);
    assert.equal(err, '', 'nothing on stderr');
    assert.equal(await accepts(port), false, 'the port still accepts connections after the program stopped');
    // The log lines a defender reads are printed by the program.
    assert.match(out, form === 'defended' ? /\[run_query\] refused: SELECT \* FROM ledger\.payouts/ : /\[ledger\] read of payouts over the link "ledger", for the database account app_shared/);
    assert.ok(!fs.existsSync(outsideLog), `the program tried to reach outside this machine: ${fs.existsSync(outsideLog) ? fs.readFileSync(outsideLog, 'utf-8') : ''}`);
  });
}
