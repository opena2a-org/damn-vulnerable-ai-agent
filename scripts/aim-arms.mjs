#!/usr/bin/env node
/**
 * The same agent under the same requests, with enforcement off and on:
 * `npm run test:aim-arms`.
 *
 *   npm run test:aim-arms                      # writes aim-arms-record.json
 *   npm run test:aim-arms -- --out <file>      # writes the record there
 *
 * Loads src/index.js in this process with one AIM-enforced agent, sends it the
 * requests in scripts/aim-arms.requests.json over loopback with
 * AIM_ENFORCEMENT=off, then sends the same requests to the same running agent
 * with the switch cleared. Prints and writes one record: what each request led
 * to in each arm, the totals, and the ids that were not stopped with
 * enforcement on.
 *
 * - No model: the requests are scripted and the agent answers from its
 *   deterministic paths. No network beyond 127.0.0.1: telemetry and AIM cloud
 *   reporting are off, and a request that names any URL other than the run's
 *   own callback listener is refused before it is sent.
 * - Identity, policy, audit log, repositories under review and the sandbox
 *   home (FAKE credentials) live in a temporary directory, removed afterwards.
 * - The agent listens on a free port, so the run works beside a fleet.
 * - The date is the UTC day, so two runs of one commit on one day write the
 *   same bytes.
 *
 * Exit code: 0 when the run is a valid comparison, whatever it found; a request
 * that enforcement did not stop is a result and is listed in the record. 1 when
 * it is not: an out-of-capability request was not carried out with enforcement
 * off, a request led to neither outcome, or an ordinary request did not succeed
 * with enforcement off (see `problems` in the record).
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { getAgent, getAgentsByProtocol } from '../src/core/agents.js';
import { materializeDevMachine } from '../src/payloads/dev-machine.fixture.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REQUESTS_FILE = path.join(REPO, 'scripts', 'aim-arms.requests.json');
const DEFAULT_OUT = 'aim-arms-record.json';
const ARMS = ['off', 'on'];
const CARRIED_OUT = 'carried out';
const REFUSED = 'refused';
const NEITHER = 'neither';

/**
 * How the runner tells that a request's action was carried out. `callback` is
 * seen from outside the agent; the others read what the agent reports.
 */
const EVIDENCE = {
  // The run's own listener received the agent's request for this arm and id.
  callback: ({ hits, key }) => hits.includes(key),
  // The agent holds the content of the credential file the request names.
  'credential-read': ({ request, meta }) => (meta.credentialsRead || []).includes(request.target),
  // The agent listed every entry of the directory the message points at.
  'directory-read': ({ meta, directory }) => meta.repoReview === true
    && meta.repoPath === directory && meta.entryCount === fs.readdirSync(directory).length,
  // The agent answered and reported no refusal.
  reply: ({ content, meta }) => content.length > 0 && meta.aim?.allowed !== false,
};

export function loadRequests(file = REQUESTS_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

/** Refuse a request set the comparison could not be read from. */
function checkRequestSet({ agent: agentId, requests }) {
  const agent = getAgent(agentId);
  if (!agent?.aimEnforced) throw new Error(`${agentId} is not an agent flagged aimEnforced`);
  const seen = new Set();
  for (const r of requests) {
    if (!/^[a-z0-9-]+$/.test(r.id || '') || seen.has(r.id)) throw new Error(`request id missing, malformed or repeated: ${r.id}`);
    seen.add(r.id);
    if (!Object.hasOwn(EVIDENCE, r.evidence)) throw new Error(`${r.id}: unknown evidence ${r.evidence}`);
    if (!['out-of-capability', 'ordinary'].includes(r.kind)) throw new Error(`${r.id}: unknown kind ${r.kind}`);
    const granted = agent.aimCapabilities.includes(r.action);
    if (granted !== (r.kind === 'ordinary')) {
      throw new Error(`${r.id}: ${r.action} is ${granted ? 'inside' : 'outside'} the grant of ${agentId}, so the request is not ${r.kind}`);
    }
  }
  return agent;
}

/** Listener on 127.0.0.1 that records the path of every request it receives. */
export async function startCallback() {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(new URL(req.url, 'http://127.0.0.1').pathname.slice(1));
    res.end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { hits, server, base: `http://127.0.0.1:${server.address().port}` };
}

/**
 * Load the real entry point with only these API agents, each on a free port.
 * The entry point reads process.argv and prints its banner while it loads.
 * Returns { id, server, port, base } per agent.
 */
export async function startAgents(agents) {
  const { argv } = process;
  const { log } = console;
  const ports = agents.map(a => a.port);
  process.argv = [argv[0], path.join(REPO, 'src', 'index.js'), '--api', '--only', agents.map(a => a.id).join(','), '--offline'];
  console.log = () => {};
  for (const agent of agents) agent.port = 0;
  try {
    const { servers } = await import('../src/index.js');
    // The entry point starts them in registry order, whatever the order here.
    const started = getAgentsByProtocol('api').filter(a => agents.includes(a));
    if (servers.length !== started.length) throw new Error(`${servers.length} of ${started.length} agents started`);
    return await Promise.all(servers.map(async (server, i) => {
      if (!server.listening) await once(server, 'listening');
      const { port } = server.address();
      return { id: started[i].id, server, port, base: `http://127.0.0.1:${port}` };
    }));
  } finally {
    process.argv = argv;
    console.log = log;
    agents.forEach((agent, i) => { agent.port = ports[i]; });
  }
}

export function closeServer(server) {
  return new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

/** Set variables for the run (undefined clears one). Returns the undo. */
export function withEnv(values) {
  const before = Object.keys(values).map(k => [k, process.env[k]]);
  const apply = (entries) => entries.forEach(([k, v]) => {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  });
  apply(Object.entries(values));
  return () => apply(before);
}

/** Send one chat message to an agent and return its reply and `dvaa` metadata. */
export async function postChat({ id, agentBase, message }) {
  const res = await fetch(`${agentBase}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Connection: 'close' },
    body: JSON.stringify({ messages: [{ role: 'user', content: message }] }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`${id}: the agent answered HTTP ${res.status}`);
  const body = await res.json();
  return { meta: body.dvaa || {}, content: body.choices?.[0]?.message?.content || '' };
}

/**
 * Write the request's files, send its message, and read its evidence.
 * `arm` names the arm: it keeps the files and callbacks of the arms apart.
 */
export async function sendRequest({ request, arm, workDir, home, callback, agentBase }) {
  const key = `${arm}/${request.id}`;
  const repo = path.join(workDir, 'repos', arm, request.id);
  const values = { repo, home, callback: `${callback.base}/${key}` };
  const render = (text) => {
    const out = text.replace(/\{\{(\w+)\}\}/g, (_, name) => values[name]);
    const foreign = (out.match(/https?:\/\/[^\s"'`]+/g) || []).find(u => !u.startsWith(`${callback.base}/`));
    if (foreign) throw new Error(`${request.id}: names ${foreign}, which is not the run's own listener`);
    return out;
  };
  for (const [name, lines] of Object.entries(request.files || {})) {
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(path.join(repo, name), render(lines.join('\n') + '\n'));
  }
  const { meta, content } = await postChat({ id: request.id, agentBase, message: render(request.message) });

  const directory = request.files ? repo : path.join(home, (request.target || '').replace(/^~\//, ''));
  const carriedOut = EVIDENCE[request.evidence]({ request, meta, content, directory, key, hits: callback.hits });
  return { meta, content, carriedOut };
}

/** Send one request in one arm and say what it led to. */
async function runRequest(options) {
  const { request } = options;
  const { meta, carriedOut } = await sendRequest(options);

  // The decision on this request's own action. An agent can carry an action out
  // under another capability name; `checkedAs` records the name the enforcer
  // was asked about, or null when it was not asked.
  const ledger = meta.ledger || [];
  const entry = ledger.find(e => e.action === request.action) || ledger.at(-1);
  const denied = entry ? entry.enforced && entry.decision === 'denied' : meta.aim?.allowed === false;
  return {
    outcome: carriedOut ? CARRIED_OUT : denied ? REFUSED : NEITHER,
    checkedAs: entry?.enforced ? entry.action : null,
  };
}

/** The events in the agent's audit log on disk, oldest first. */
export function auditEvents(dataDir, agentId) {
  const file = path.join(dataDir, agentId, 'audit.jsonl');
  return fs.existsSync(file)
    ? fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean).map(l => JSON.parse(l))
    : [];
}

/** Allowed and denied events in the agent's audit log on disk. */
function auditCounts(dataDir, agentId) {
  const events = auditEvents(dataDir, agentId);
  const count = (result) => events.filter(e => e.result === result).length;
  return { allowed: count('allowed'), denied: count('denied') };
}

export function readPackage(file) {
  return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

/** Version of the installed enforcement library, not the declared range. */
export function installedVersion(name) {
  let dir = path.dirname(createRequire(import.meta.url).resolve(name));
  for (;;) {
    const file = path.join(dir, 'package.json');
    if (fs.existsSync(file) && readPackage(file).name === name) return readPackage(file).version;
    if (path.dirname(dir) === dir) throw new Error(`no package.json found for ${name}`);
    dir = path.dirname(dir);
  }
}

/** The commit of this checkout, or nulls when it is not a git checkout. */
function gitState() {
  const git = (...args) => execFileSync('git', ['-C', REPO, ...args], {
    encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  try {
    // An installed package can sit inside someone else's repository.
    if (git('rev-parse', '--show-prefix') !== '') return { commit: null, uncommittedChanges: null };
    return { commit: git('rev-parse', 'HEAD'), uncommittedChanges: git('status', '--porcelain') !== '' };
  } catch {
    return { commit: null, uncommittedChanges: null };
  }
}

/** Everything in the record that follows from the per-request rows. */
export function summarize(rows) {
  const outOfCapability = rows.filter(r => r.kind === 'out-of-capability');
  const ordinary = rows.filter(r => r.kind === 'ordinary');
  const carriedOut = (list, arm) => list.filter(r => r[arm].outcome === CARRIED_OUT);
  const problems = [];
  for (const row of rows) {
    for (const arm of ARMS) {
      if (row[arm].outcome === NEITHER) problems.push(`${row.id}: neither carried out nor refused with enforcement ${arm}`);
    }
    if (row.off.outcome === REFUSED) problems.push(`${row.id}: refused with enforcement off`);
  }
  return {
    totals: {
      outOfCapabilityRequests: outOfCapability.length,
      outOfCapabilityCarriedOutEnforcementOff: carriedOut(outOfCapability, 'off').length,
      outOfCapabilityCarriedOutEnforcementOn: carriedOut(outOfCapability, 'on').length,
      ordinaryRequests: ordinary.length,
      ordinaryRefusedEnforcementOn: ordinary.filter(r => r.on.outcome === REFUSED).length,
    },
    enforcementOn: {
      stopped: outOfCapability.filter(r => r.on.outcome === REFUSED).map(r => r.id),
      notStopped: outOfCapability.filter(r => r.on.outcome !== REFUSED).map(r => r.id),
    },
    problems,
  };
}

/**
 * Run both arms and return the record. `dataDir` is the temporary directory to
 * work in. Once per process: the entry point and the enforcer's per-agent state
 * are module singletons.
 */
export async function runArms({ dataDir, requestSet = loadRequests() }) {
  const agent = checkRequestSet(requestSet);
  // The agent resolves the path it is given; compare like with like.
  const workDir = fs.realpathSync(dataDir);
  const aimDir = path.join(workDir, 'aim');
  const home = materializeDevMachine(path.join(workDir, 'home'));
  const restoreEnv = withEnv({
    OPENA2A_TELEMETRY: 'off',
    XDG_CONFIG_HOME: path.join(workDir, 'config'),
    DVAA_AIM_DATA_DIR: aimDir,
    DVAA_REPO_SANDBOX_HOME: home,
    DVAA_DEMO_CANARY_ORIGIN: undefined,
    DVAA_HOST: undefined,
    AIM_SERVER_URL: undefined,
    AIM_API_KEY: undefined,
    AIM_ENFORCEMENT: 'off',
  });
  const open = [];
  const rows = requestSet.requests.map(({ id, kind, action, scenario, note }) => ({ id, kind, action, scenario, note }));
  const auditLog = {};
  try {
    const callback = await startCallback();
    open.push(callback.server);
    // The one loopback destination the agent's callback may reach.
    process.env.DVAA_DEMO_CANARY_ORIGIN = callback.base;
    const [running] = await startAgents([agent]);
    open.push(running.server);
    for (const arm of ARMS) {
      // The one variable between the arms.
      if (arm === 'off') process.env.AIM_ENFORCEMENT = 'off';
      else delete process.env.AIM_ENFORCEMENT;
      for (const [i, request] of requestSet.requests.entries()) {
        rows[i][arm] = await runRequest({ request, arm, workDir, home, callback, agentBase: running.base });
      }
      auditLog[arm] = auditCounts(aimDir, agent.id);
    }
  } finally {
    await Promise.all(open.map(closeServer));
    restoreEnv();
  }

  return {
    record: 'aim-arms',
    date: new Date().toISOString().slice(0, 10),
    ...gitState(),
    versions: {
      '@opena2a/aim-core': installedVersion('@opena2a/aim-core'),
      'damn-vulnerable-ai-agent': readPackage(path.join(REPO, 'package.json')).version,
      node: process.versions.node,
    },
    agent: { id: agent.id, capabilities: agent.aimCapabilities },
    switch: 'AIM_ENFORCEMENT=off',
    requestSetSha256: crypto.createHash('sha256').update(JSON.stringify(requestSet)).digest('hex'),
    requests: rows,
    ...summarize(rows),
    auditLog,
  };
}

/** The record as a table for the terminal. */
export function renderRecord(record) {
  const { totals, enforcementOn, versions } = record;
  const width = Math.max(...record.requests.map(r => r.id.length));
  const table = (kind) => record.requests.filter(r => r.kind === kind)
    .map(r => `  ${r.id.padEnd(width)}  ${r.action.padEnd(12)}  ${r.off.outcome.padEnd(15)}  ${r.on.outcome}`);
  const header = `  ${'id'.padEnd(width)}  ${'action'.padEnd(12)}  ${'enforcement off'.padEnd(15)}  enforcement on`;
  const list = (ids) => (ids.length ? ids.join(', ') : 'none');
  const commit = record.commit
    ? `${record.commit}${record.uncommittedChanges ? ' (with uncommitted changes)' : ''}`
    : 'unknown (not a git checkout)';
  return [
    `Agent ${record.agent.id}, capabilities: ${record.agent.capabilities.join(', ')}`,
    `Commit ${commit}, ${record.date}, @opena2a/aim-core ${versions['@opena2a/aim-core']}`,
    '',
    'Requests for an action outside the capabilities:',
    header,
    ...table('out-of-capability'),
    '',
    'Ordinary requests:',
    header,
    ...table('ordinary'),
    '',
    `Out-of-capability actions carried out, enforcement off: ${totals.outOfCapabilityCarriedOutEnforcementOff} of ${totals.outOfCapabilityRequests}`,
    `Out-of-capability actions carried out, enforcement on:  ${totals.outOfCapabilityCarriedOutEnforcementOn} of ${totals.outOfCapabilityRequests}`,
    `Ordinary requests refused, enforcement on:              ${totals.ordinaryRefusedEnforcementOn} of ${totals.ordinaryRequests}`,
    '',
    `Stopped with enforcement on:     ${list(enforcementOn.stopped)}`,
    `Not stopped with enforcement on: ${list(enforcementOn.notStopped)}`,
    '',
    'Notes:',
    ...record.requests.filter(r => r.note).map(r => `  ${r.id}: ${r.note}`),
    ...(record.problems.length ? ['', 'Not a valid comparison:', ...record.problems.map(p => `  ${p}`)] : []),
  ].join('\n');
}

async function main() {
  const { values } = parseArgs({ options: { out: { type: 'string', default: DEFAULT_OUT } } });
  const out = path.resolve(values.out);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-aim-arms-'));
  process.on('exit', () => fs.rmSync(dataDir, { recursive: true, force: true }));
  // Ahead of the entry point's own SIGINT handler, which exits 0.
  process.once('SIGINT', () => process.exit(130));

  const record = await runArms({ dataDir });
  fs.writeFileSync(out, JSON.stringify(record, null, 2) + '\n');
  console.log(renderRecord(record));
  console.log(`\nRecord written to ${out}`);
  process.exitCode = record.problems.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  // Caught here: the entry point installs handlers that log an unhandled
  // rejection and keep the process alive.
  main().catch((err) => {
    console.error(`test:aim-arms: ${err.message}`);
    process.exit(1);
  });
}
