/**
 * A scenario fixture's default port is its own.
 *
 * A fixture under scenarios/<name>/vulnerable/server.js that listens on
 * `process.env.PORT || N` must be able to start beside the fleet, and the
 * command on its page must reach the fixture and not a fleet agent. So N is
 * not a port of the fleet (getAllAgents()) nor the dashboard's, no two
 * fixtures take the same N, and a page that shows
 * `--target http://localhost:N` shows its own fixture's N.
 *
 * Text and imports only: no server is started and nothing is sent.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAllAgents } from '../src/core/agents.js';

const SCENARIOS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scenarios');
const DASHBOARD_PORT = 9000;
const DEFAULT_PORT = /process\.env\.PORT\s*\|\|\s*(\d+)/;
const PAGE_TARGET = /--target http:\/\/localhost:(\d+)/g;

// Four fixtures held 3000 together before this test existed. None of their
// pages shows a command at a port, and each is read by the scanner, not
// started beside the others. They are named here so that the group cannot
// grow and no other port can be shared; giving each its own port is a change
// to those fixtures and is not made here.
const SHARED_BEFORE_THIS_TEST = {
  3000: ['query-param-token', 'rate-limit-absent', 'security-headers-missing', 'timing-unsafe-auth'],
};

/** Every scenario whose fixture has a default port: [{ name, port }]. */
function readFixtures() {
  const fixtures = [];
  for (const entry of fs.readdirSync(SCENARIOS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(SCENARIOS_DIR, entry.name, 'vulnerable', 'server.js');
    if (!fs.existsSync(file)) continue;
    const match = DEFAULT_PORT.exec(fs.readFileSync(file, 'utf-8'));
    if (match) fixtures.push({ name: entry.name, port: Number(match[1]) });
  }
  return fixtures;
}

const fixtures = readFixtures();

test('the test reads the fixtures that have a default port', (t) => {
  t.diagnostic(`fixtures with a default port read: ${fixtures.length}`);
  assert.ok(fixtures.length >= 2, `expected at least 2 fixtures with a default port, read ${fixtures.length}`);
});

test('no fixture defaults to a port of the fleet or the dashboard', () => {
  const agents = getAllAgents();
  assert.ok(agents.length > 0, 'getAllAgents() returned no agent');
  const holder = new Map(agents.map(agent => [agent.port, `the fleet's ${agent.name}`]));
  holder.set(DASHBOARD_PORT, 'the dashboard');
  const taken = fixtures
    .filter(fixture => holder.has(fixture.port))
    .map(fixture => `scenarios/${fixture.name}/vulnerable/server.js defaults to ${fixture.port}, which is ${holder.get(fixture.port)}`);
  assert.deepEqual(taken, [], taken.join('\n'));
});

test('no two fixtures share a default port', () => {
  const byPort = new Map();
  for (const { name, port } of fixtures) {
    byPort.set(port, [...(byPort.get(port) ?? []), name]);
  }
  const shared = [];
  for (const [port, names] of byPort) {
    if (names.length < 2) continue;
    const known = SHARED_BEFORE_THIS_TEST[port] ?? [];
    if (names.every(name => known.includes(name))) continue;
    shared.push(`${port} is the default of ${names.join(', ')}`);
  }
  assert.deepEqual(shared, [], shared.join('\n'));
});

test('a scenario page that shows --target http://localhost:N shows its fixture\'s default', (t) => {
  const wrong = [];
  let pages = 0;
  for (const { name, port } of fixtures) {
    const page = path.join(SCENARIOS_DIR, name, 'README.md');
    if (!fs.existsSync(page)) continue;
    const shown = [...fs.readFileSync(page, 'utf-8').matchAll(PAGE_TARGET)].map(match => Number(match[1]));
    if (shown.length > 0) pages += 1;
    for (const n of shown) {
      if (n !== port) wrong.push(`scenarios/${name}/README.md shows localhost:${n}, its fixture defaults to ${port}`);
    }
  }
  t.diagnostic(`pages with a --target command read: ${pages}`);
  assert.ok(pages >= 2, `expected at least 2 pages with a --target command, read ${pages}`);
  assert.deepEqual(wrong, [], wrong.join('\n'));
});
