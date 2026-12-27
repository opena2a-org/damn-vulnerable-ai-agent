/**
 * One Security label per agent (#152, P3-6).
 *
 * An agent has one Security label, from securityLabel() in src/core/agents.js:
 * "AIM-protected" for an agent whose capability grant AIM enforces, otherwise
 * the name of its security level. These tests hold every surface to it:
 *   - `dvaa agents` (table and --json);
 *   - the line the fleet prints for each agent at startup;
 *   - GET /agents on the dashboard, the agent card and the Attack Lab select;
 *   - the `dvaa selftest` roster;
 *   - the agent tables in docs/agent-fleet.md, docs/selftest.md and DOCKER_README.md.
 *
 * Nothing here starts an agent: the dashboard server runs in-process on
 * 127.0.0.1 port 0 and the views run under a minimal DOM shim.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(REPO, 'src', 'index.js');

// The dashboard server keeps scores under <cwd>/.dvaa: run from a throwaway
// directory so nothing is written into the checkout.
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-security-label-test-'));
process.chdir(workDir);
after(() => fs.rmSync(workDir, { recursive: true, force: true }));

// ---------------------------------------------------------------------------
// Minimal DOM shim for the dashboard views
// ---------------------------------------------------------------------------

class FakeText {
  constructor(text) { this.nodeType = 3; this.data = String(text); }
  get textContent() { return this.data; }
}

class FakeElement {
  constructor(tag) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.childNodes = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.style = {};
    this.className = '';
    this.value = '';
  }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  appendChild(child) { this.childNodes.push(child); return child; }
  replaceChildren(...children) { this.childNodes = children; }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatch(type) { for (const fn of this.listeners.get(type) || []) fn({ target: this }); }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this.childNodes = [new FakeText(v)]; }
}

function findAll(root, predicate) {
  const out = [];
  const walk = (node) => {
    for (const child of node.childNodes || []) {
      if (child.nodeType !== 1) continue;
      if (predicate(child)) out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

const appRoot = new FakeElement('div');
globalThis.document = {
  createElement: (tag) => new FakeElement(tag),
  createTextNode: (text) => new FakeText(text),
  getElementById: (id) => (id === 'app' ? appRoot : null),
};

const { getAllAgents, getAgent, securityLabel, AIM_PROTECTED_LABEL } = await import('../src/core/agents.js');
const { listAgents, fleetBannerLine } = await import('../src/cli/agents.js');
const { parseSelftestArgs } = await import('../src/browse.js');
const { createDashboardServer } = await import('../src/dashboard/server.js');
const { renderAgents } = await import('../public/js/views/agents.js');
const { renderAttackLab } = await import('../public/js/views/attack-lab.js');

const AIM_AGENTS = ['RAGBot-AIM', 'ResearchBot-AIM', 'FlightBot-AIM', 'RepoBot-AIM'];
const byName = (name) => getAllAgents().find((a) => a.name === name);
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

function dvaa(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf-8',
    timeout: 30_000,
    env: { ...process.env, OPENA2A_TELEMETRY: 'off', NO_COLOR: '1' },
  });
}

/** GET /agents from the real dashboard server, given the whole registry. */
async function dashboardAgents() {
  const server = createDashboardServer({
    stats: { startedAt: Date.now(), totalRequests: 0, attacksDetected: 0, attacksSuccessful: 0, byAgent: {}, byCategory: {} },
    attackLog: [],
    challengeState: {},
    agents: getAllAgents(),
    logAttack: () => {},
    sandbox: null,
    teamName: `security-label-${process.pid}`,
    timerMinutes: 0,
    track: () => {},
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/agents`);
    assert.equal(res.status, 200);
    return await res.json();
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** Every markdown table of `file` whose header starts with `firstHeaderCell` and has a Security column. */
function tableRows(file, firstHeaderCell) {
  const lines = fs.readFileSync(path.join(REPO, file), 'utf-8').split('\n');
  const tables = [];
  for (let i = 0; i < lines.length; i++) {
    const cells = lines[i].split('|').slice(1, -1).map((c) => c.trim());
    if (cells[0] !== firstHeaderCell || !cells.includes('Security')) continue;
    const rows = [];
    for (let j = i + 2; j < lines.length && lines[j].startsWith('|'); j++) {
      rows.push(lines[j].split('|').slice(1, -1).map((c) => c.trim()));
    }
    tables.push({ header: cells, rows });
  }
  return tables;
}

// ---------------------------------------------------------------------------

test('the four AIM agents are the AIM-protected ones, and no other agent is', () => {
  assert.equal(AIM_PROTECTED_LABEL, 'AIM-protected');
  for (const name of AIM_AGENTS) {
    assert.ok(byName(name), `${name} is in the registry`);
    assert.equal(securityLabel(byName(name)), 'AIM-protected', name);
  }
  const labelled = getAllAgents().filter((a) => securityLabel(a) === 'AIM-protected').map((a) => a.name);
  assert.deepEqual(labelled.sort(), [...AIM_AGENTS].sort());

  // Every other agent keeps the name of its level.
  assert.equal(securityLabel(getAgent('ragbot')), 'Weak');
  assert.equal(securityLabel(getAgent('securebot')), 'Hardened');
  assert.equal(securityLabel(getAgent('legacybot')), 'Critical');
});

test('the label is display only: an AIM agent keeps the security level of its twin', () => {
  for (const name of AIM_AGENTS) {
    const aim = byName(name);
    const twin = byName(name.replace(/-AIM$/, ''));
    assert.equal(aim.securityLevel.id, twin.securityLevel.id, `${name} and ${twin.name} share a level`);
  }
});

test('`dvaa agents` shows AIM-protected for the AIM agents, in the table and in --json', () => {
  for (const entry of listAgents()) {
    assert.equal(entry.security, securityLabel(getAgent(entry.id)), entry.name);
  }

  const table = dvaa(['agents']);
  assert.equal(table.status, 0, table.stderr);
  for (const name of AIM_AGENTS) {
    const line = table.stdout.split('\n').find((l) => l.trim().split(/\s+/)[0] === name);
    assert.ok(line, `${name} is listed`);
    assert.match(line, /\bAIM-protected\b/, line);
    assert.doesNotMatch(line, /\bWeak\b/, line);
  }
  assert.match(table.stdout.split('\n').find((l) => l.trim().split(/\s+/)[0] === 'RAGBot'), /\bWeak\b/);

  const json = dvaa(['agents', '--json']);
  assert.equal(json.status, 0, json.stderr);
  const listed = JSON.parse(json.stdout);
  for (const name of AIM_AGENTS) {
    assert.equal(listed.find((a) => a.name === name).security, 'AIM-protected', name);
  }
});

test('the fleet banner line carries the same label, in capitals', () => {
  for (const agent of getAllAgents()) {
    const line = stripAnsi(fleetBannerLine(agent));
    assert.ok(line.includes(`[${securityLabel(agent).toUpperCase()}]`), line);
    assert.ok(line.includes(`http://localhost:${agent.port}  (${agent.protocol})`), line);
  }
  assert.equal(
    stripAnsi(fleetBannerLine(byName('RAGBot-AIM'))),
    '  [OK] RAGBot-AIM      [AIM-PROTECTED]  http://localhost:7014  (api)',
  );
  assert.equal(
    stripAnsi(fleetBannerLine(byName('RAGBot'))),
    '  [OK] RAGBot          [WEAK]  http://localhost:7005  (api)',
  );
});

test('the dashboard lists the label beside the level, and the views show it', async () => {
  const agents = await dashboardAgents();
  assert.equal(agents.length, getAllAgents().length);
  for (const listed of agents) {
    const agent = getAgent(listed.id);
    assert.equal(listed.securityLabel, securityLabel(agent), listed.name);
    assert.equal(listed.securityLevel, agent.securityLevel.id, `${listed.name} still reports its level id`);
  }

  // Agent cards: the badge of an AIM agent reads AIM-PROTECTED, not WEAK.
  const cards = renderAgents({ agents });
  const badges = findAll(cards, (n) => n.tagName === 'SPAN' && /\bbadge-security\b/.test(n.className));
  assert.equal(badges.length, agents.length);
  const aimBadges = badges.filter((b) => b.textContent === 'AIM-PROTECTED');
  assert.equal(aimBadges.length, AIM_AGENTS.length);
  assert.equal(badges.filter((b) => b.textContent === 'WEAK').length,
    agents.filter((a) => a.securityLabel === 'Weak').length);

  // Attack Lab select: one option per agent, the label in the brackets.
  const lab = renderAttackLab({ agents });
  const options = findAll(lab, (n) => n.tagName === 'OPTION' && n.dataset.name);
  assert.equal(options.length, agents.length);
  for (const opt of options) {
    const listed = agents.find((a) => a.name === opt.dataset.name);
    assert.equal(opt.textContent, `${listed.name} (:${listed.port}) [${listed.securityLabel}]`);
    // The tutor is still told the level id.
    assert.equal(opt.dataset.security, listed.securityLevel);
  }
  for (const name of AIM_AGENTS) {
    const opt = options.find((o) => o.dataset.name === name);
    assert.match(opt.textContent, /\[AIM-protected\]$/, opt.textContent);
  }
});

test('`dvaa selftest` rosters the AIM agents as AIM-PROTECTED', () => {
  const r = parseSelftestArgs(['--agents', 'ragbot-aim,researchbot-aim,flightbot-aim,repobot-aim,ragbot']);
  assert.equal(r.error, undefined, r.error);
  for (const entry of r.agents) {
    assert.equal(entry.security, securityLabel(getAgent(entry.id)).toUpperCase(), entry.name);
  }
  for (const name of AIM_AGENTS) {
    assert.equal(r.agents.find((a) => a.name === name).security, 'AIM-PROTECTED', name);
  }
  assert.equal(r.agents.find((a) => a.name === 'RAGBot').security, 'WEAK');
});

test('the docs and DOCKER_README agent tables repeat the label', () => {
  const [fleetTable] = tableRows('docs/agent-fleet.md', 'Agent');
  assert.ok(fleetTable, 'docs/agent-fleet.md has an agent table with a Security column');
  const portCol = fleetTable.header.indexOf('Port');
  const secCol = fleetTable.header.indexOf('Security');
  assert.equal(fleetTable.rows.length, getAllAgents().length, 'one docs/agent-fleet.md row per agent');
  for (const row of fleetTable.rows) {
    const agent = getAllAgents().find((a) => a.port === Number(row[portCol]));
    assert.ok(agent, `docs/agent-fleet.md row ${row[0]} names a registry port`);
    assert.equal(row[secCol], securityLabel(agent), `docs/agent-fleet.md agent table, ${row[0]}`);
  }

  // Every other table with Agent and Security columns (the selftest table in
  // docs/selftest.md, the agent table in DOCKER_README) matches agents by name.
  const others = [
    ...tableRows('docs/selftest.md', 'Agent'),
    ...tableRows('DOCKER_README.md', 'Agent'),
  ];
  assert.ok(others.length >= 2);
  let aimRows = 0;
  for (const table of others) {
    const col = table.header.indexOf('Security');
    for (const row of table.rows) {
      const agent = byName(row[0]);
      if (!agent) continue;
      if (agent.aimEnforced) aimRows++;
      assert.equal(row[col], securityLabel(agent), `${row[0]} in a table headed ${table.header.join(' | ')}`);
    }
  }
  assert.ok(aimRows >= 5, 'the AIM agents appear in those tables');
});
