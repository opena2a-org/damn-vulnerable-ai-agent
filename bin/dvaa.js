#!/usr/bin/env node
/**
 * Start file of the `dvaa` command (the `bin` entry of package.json).
 *
 * It compares the running Node.js with the one package.json asks for in
 * `engines.node`, before any file of the lab is loaded. On an older Node.js
 * it prints one line to stderr and exits 1; otherwise it loads src/index.js.
 *
 * Two things keep that line reachable on an old Node.js:
 *   - no static import of the lab's own code: a static import is loaded
 *     before the first line here runs, and the lab's files use syntax and
 *     modules an older Node.js does not have;
 *   - only syntax a Node.js 18 can parse.
 * test/node-version-start.test.js holds both, and the line.
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** `24.1.0`, `v24.1.0` or `24.1.0-nightly...` as three numbers; null for a text that is not a version. */
export function parseVersion(text) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?![\d.])/.exec(String(text).trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/**
 * The lowest version an `engines.node` range of the form `>=X`, `>=X.Y` or
 * `>=X.Y.Z` allows, as three numbers; null for any other range.
 */
export function neededVersion(range) {
  const match = /^>=\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(String(range).trim());
  return match ? [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)] : null;
}

/**
 * True when `running` (a version text) is below `needed` (three numbers).
 * A text that cannot be read as a version is treated as too old.
 */
export function isTooOld(running, needed) {
  const have = parseVersion(running);
  if (!have) return true;
  for (let i = 0; i < 3; i += 1) {
    if (have[i] !== needed[i]) return have[i] < needed[i];
  }
  return false;
}

/** The one line an older Node.js gets. `24.0.0` is written `24`, `24.3.0` is written `24.3`. */
export function tooOldLine(running, needed) {
  const parts = needed.slice();
  while (parts.length > 1 && parts[parts.length - 1] === 0) parts.pop();
  return `Damn Vulnerable AI Agent needs Node.js ${parts.join('.')} or newer; this is Node.js ${String(running).trim()}.`;
}

/** What package.json asks for, or null when it cannot be read: then nothing is refused here. */
export function neededFromPackage() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));
    return neededVersion(pkg.engines.node);
  } catch (err) {
    return null;
  }
}

/**
 * True when this file is the one `node` was started with. npm starts it
 * through a link in node_modules/.bin, so both paths are resolved first.
 */
function startedDirectly() {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch (err) {
    return false;
  }
}

if (startedDirectly()) {
  const needed = neededFromPackage();
  const running = process.versions.node;
  if (needed && isTooOld(running, needed)) {
    process.stderr.write(`${tooOldLine(running, needed)}\n`);
    process.exitCode = 1;
  } else {
    await import('../src/index.js');
  }
}
