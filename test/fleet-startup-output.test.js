/**
 * What the fleet prints when it starts (#152): every agent under its own
 * heading, before the HackMyAgent examples; no ANSI codes with NO_COLOR; and
 * an "all agents" loop that names every API port.
 *
 * The real entry point runs in a child process with its output in a file. The
 * child gives every agent a free loopback port and starts no dashboard, so the
 * test runs beside a fleet that is already up.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getAllAgents, getAgentsByProtocol } from '../src/core/agents.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(REPO, 'src', 'index.js');
const HEADINGS = { api: 'API Agents (OpenAI-compatible):', mcp: 'MCP Servers:', a2a: 'A2A Agents:' };

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-startup-output-'));
after(() => fs.rmSync(workDir, { recursive: true, force: true }));

const url = (file) => JSON.stringify(pathToFileURL(path.join(REPO, file)).href);

/** Start these agents on free ports, stop, and return what was printed. */
function startupOutput({ ids = getAllAgents().map(a => a.id), env = {}, terminal = false } = {}) {
  const script = `
    import { getAllAgents } from ${url('src/core/agents.js')};
    getAllAgents().forEach((a) => { a.port = 0; });
    ${terminal ? 'process.stdout.isTTY = true;' : ''}
    process.argv = [process.execPath, ${JSON.stringify(CLI)}, '--all', '--offline', '--only', ${JSON.stringify(ids.join(','))}];
    await import(${url('src/index.js')});
    setImmediate(() => process.exit(0));
  `;
  const file = path.join(workDir, 'out.txt');
  const out = fs.openSync(file, 'w');
  try {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: workDir,
      encoding: 'utf-8',
      timeout: 30_000,
      stdio: ['ignore', out, 'pipe'],
      env: { PATH: process.env.PATH, HOME: workDir, XDG_CONFIG_HOME: workDir, TMPDIR: workDir, OPENA2A_TELEMETRY: 'off', ...env },
    });
    const text = fs.readFileSync(file, 'utf-8');
    assert.equal(r.status, 0, `signal=${r.signal}\nstdout: ${text}\nstderr: ${r.stderr}`);
    return text;
  } finally {
    fs.closeSync(out);
  }
}

/** The lines from a heading to the next blank line, the heading left out. */
function linesUnder(text, heading) {
  const lines = text.split('\n');
  const start = lines.indexOf(heading);
  assert.notEqual(start, -1, `no "${heading}" in:\n${text}`);
  return lines.slice(start + 1, lines.indexOf('', start));
}

const okLine = (line) => {
  const m = line.match(/^ {2}\[OK\] (.+?) +\[([A-Z-]+)\] {2}http:\/\/localhost:(\d+) {2}\((\w+)\)$/);
  assert.ok(m, `not an agent line: ${JSON.stringify(line)}`);
  return { name: m[1], label: m[2], port: Number(m[3]), protocol: m[4] };
};

test('with output to a file, each agent is listed under its heading and the loop names every API port', () => {
  const text = startupOutput({ env: { NO_COLOR: '1' } });
  assert.ok(!text.includes('\x1b['), `ANSI codes in:\n${JSON.stringify(text)}`);

  const listed = {};
  for (const [protocol, heading] of Object.entries(HEADINGS)) {
    listed[protocol] = linesUnder(text, heading).map(okLine);
    assert.deepEqual(
      listed[protocol].map(({ name, label }) => ({ name, label })),
      getAgentsByProtocol(protocol).map(a => ({
        name: a.name,
        label: a.aimEnforced ? 'AIM-PROTECTED' : a.securityLevel.id.toUpperCase(),
      })),
    );
    assert.ok(listed[protocol].every(a => a.protocol === protocol && a.port > 0));
  }
  assert.equal(text.match(/\[OK\]/g).length, getAllAgents().length, 'an agent is printed outside its heading');

  const loop = text.match(/# Full aggressive test on all agents\n +for port in ([\d ]+); do\n/);
  assert.ok(loop, `no all-agents loop in:\n${text}`);
  assert.deepEqual(loop[1].split(' ').map(Number), listed.api.map(a => a.port).sort((a, b) => a - b));
});

test('on a terminal the labels are colored, and NO_COLOR turns that off', () => {
  const ids = ['helperbot'];
  assert.match(startupOutput({ ids, terminal: true }), /\x1b\[33m\[WEAK\]\x1b\[0m/);
  assert.ok(!startupOutput({ ids, terminal: true, env: { NO_COLOR: '1' } }).includes('\x1b['));
});

test('a scoped fleet prints no heading or loop for a protocol it does not start', () => {
  const text = startupOutput({ ids: ['toolbot'] });
  assert.deepEqual(linesUnder(text, HEADINGS.mcp).map(okLine).map(a => a.name), ['ToolBot']);
  assert.ok(!text.includes(HEADINGS.api) && !text.includes(HEADINGS.a2a), text);
  assert.ok(!text.includes('for port in'), text);
});

test('AIM agents are not labelled protected when enforcement is off', () => {
  const text = startupOutput({ ids: ['ragbot-aim'], env: { AIM_ENFORCEMENT: 'off' } });
  assert.equal(okLine(linesUnder(text, HEADINGS.api)[0]).label, 'WEAK');
});
