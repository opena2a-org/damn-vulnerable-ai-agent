/**
 * A subcommand that throws reports no telemetry event: none is sent, and none
 * is built, so OPENA2A_TELEMETRY_DEBUG=print does not show one that never
 * leaves the process. docs/telemetry.md states this.
 *
 * Spawns the real CLI with OPENA2A_TELEMETRY_URL pointed at a local mock and
 * the telemetry config in a temporary directory, so no real endpoint is
 * contacted and the machine's own opt-out is neither read nor written.
 */

import test from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.js');

// Loaded with --import before the CLI. `dvaa agents --help` prints its usage
// with console.log and returns 0; with this preload that call throws instead,
// inside the subcommand, without changing any file of the CLI.
const THROWING_PRELOAD = 'data:text/javascript,' + encodeURIComponent(
  "console.log = () => { throw Object.assign(new Error('subcommand threw'), { code: 'TEST_THROW' }); };",
);

/** Run `dvaa agents --help` and return its exit code, stderr and the events posted. */
async function runAgentsHelp(t, nodeArgs = []) {
  const sandbox = mkdtempSync(path.join(tmpdir(), 'dvaa-tele-throw-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  // The two places the SDK looks for its config: with and without XDG_CONFIG_HOME.
  for (const dir of [path.join(sandbox, 'opena2a'), path.join(sandbox, '.config', 'opena2a')]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'telemetry.json'),
      JSON.stringify({ enabled: true, installId: '00000000-0000-4000-8000-000000000001' }) + '\n',
    );
  }

  const posted = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => { posted.push(body); res.end('{}'); });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const env = { ...process.env };
  delete env.DO_NOT_TRACK;
  const child = spawn(process.execPath, [...nodeArgs, CLI, 'agents', '--help'], {
    env: {
      ...env,
      OPENA2A_TELEMETRY: 'on',
      OPENA2A_TELEMETRY_DEBUG: 'print',
      OPENA2A_TELEMETRY_URL: `http://127.0.0.1:${server.address().port}/ev`,
      XDG_CONFIG_HOME: sandbox,
      HOME: sandbox,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  // A request still on the socket when the CLI exits gets time to arrive.
  await new Promise((resolve) => setTimeout(resolve, 300));
  return { code, stderr, posted };
}

test('a subcommand that throws builds and sends no telemetry event', async (t) => {
  const { code, stderr, posted } = await runAgentsHelp(t, ['--import', THROWING_PRELOAD]);
  assert.match(stderr, /subcommand threw/, 'the error should still be printed');
  assert.notStrictEqual(code, 0, 'the run should still fail');
  assert.doesNotMatch(stderr, /"install_id"/, 'the debug output should show no event');
  assert.deepStrictEqual(posted, [], 'no event should be sent');
});

test('control: the same subcommand prints and sends one event when it returns', async (t) => {
  const { code, stderr, posted } = await runAgentsHelp(t);
  assert.strictEqual(code, 0);
  assert.match(stderr, /"install_id"/, 'the debug output should show the event');
  assert.strictEqual(posted.length, 1);
  assert.strictEqual(JSON.parse(posted[0]).event, 'command');
});
