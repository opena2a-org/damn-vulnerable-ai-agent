/**
 * The --offline banner and the demo run script describe telemetry the way
 * README §Telemetry does: usage telemetry, whose events carry an install ID
 * that identifies the machine. Neither calls it anonymous.
 *
 * The Settings view's wording is checked in test/dashboard-ui.test.js, where
 * the view is rendered.
 *
 * Network-free: imports one constant and reads two files. No server starts
 * and the telemetry SDK is not initialised.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OFFLINE_BANNER } from '../src/telemetry/offline-banner.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf-8');

test('the --offline banner says usage telemetry and names the install ID', () => {
  assert.match(OFFLINE_BANNER, /^Offline mode: /);
  assert.match(OFFLINE_BANNER, /usage telemetry disabled/);
  assert.match(OFFLINE_BANNER, /machine's install ID/);
  assert.doesNotMatch(OFFLINE_BANNER, /anonymous/i);
});

test('the --offline banner makes no claim about the network', () => {
  // It is printed right after "Loopback connections still work.", and the
  // fleet still makes loopback calls (the demo canary) with --offline.
  assert.doesNotMatch(OFFLINE_BANNER, /no network calls/i);
  assert.doesNotMatch(OFFLINE_BANNER, /network|connection/i);
});

test('the server prints the banner from that one constant', () => {
  const source = read('src/index.js');
  assert.match(source, /if \(offline\) console\.log\(`\$\{OFFLINE_BANNER\}\\n`\);/);
  assert.doesNotMatch(
    source,
    /console\.log\(['"`]Offline mode:/,
    'src/index.js should not carry a second copy of the banner text',
  );
});

test('the demo run script shows the banner the server prints', () => {
  const script = read('docs/demo/RUN_SCRIPT.md');
  assert.ok(
    script.split('\n').includes(OFFLINE_BANNER),
    'docs/demo/RUN_SCRIPT.md should quote the --offline banner as its expected output; update it when the banner changes',
  );
});

test('the demo run script does not call telemetry anonymous', () => {
  const script = read('docs/demo/RUN_SCRIPT.md');
  assert.doesNotMatch(script, /anonymous/i);
  assert.doesNotMatch(script, /no network calls/i);
  assert.match(script, /usage telemetry post, which carries an install ID that identifies the machine/);
});
