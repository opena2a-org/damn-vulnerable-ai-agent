/**
 * The pages under docs/ that own what the README used to hold.
 *
 * The README is a front door: it says what DVAA is, how to start it and where
 * each subject lives. Each subject has one page, listed here. A test that
 * holds a sentence, a table or an example to the code reads it from the page
 * that owns it, through this list, so a page that is renamed or removed fails
 * the tests that read it. test/readme-front-door.test.js holds that the README
 * links every page listed here.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export const PAGES = {
  setup: 'docs/setup.md',
  networkExposure: 'docs/network-exposure.md',
  upgrading: 'docs/upgrading.md',
  configuration: 'docs/configuration.md',
  troubleshooting: 'docs/troubleshooting.md',
  agents: 'docs/agent-fleet.md',
  attackCategories: 'docs/attack-categories.md',
  protocols: 'docs/protocols.md',
  dashboard: 'docs/dashboard.md',
  cli: 'docs/cli.md',
  hackmyagent: 'docs/hackmyagent.md',
  attackToDefense: 'docs/attack-to-defense.md',
  selftest: 'docs/selftest.md',
  aim: 'docs/aim-protected-agent.md',
  ctfChallenges: 'docs/ctf-challenges.md',
  scenarios: 'docs/infrastructure-scenarios.md',
  coverage: 'docs/coverage/README.md',
  telemetry: 'docs/telemetry.md',
  runningTheTests: 'docs/testing/running-the-tests.md',
};

/** The text of the README. */
export function readReadme() {
  return fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf-8');
}

/** The text of one page, by its key in PAGES. */
export function readPage(key) {
  assert(key in PAGES, `no page is listed under "${key}"`);
  return fs.readFileSync(path.join(REPO_ROOT, PAGES[key]), 'utf-8');
}

/** The README and every page, as `{ file, text }`, the README first. */
export function readmeAndPages() {
  return [
    { file: 'README.md', text: readReadme() },
    ...Object.keys(PAGES).map(key => ({ file: PAGES[key], text: readPage(key) })),
  ];
}

function assert(ok, message) {
  if (!ok) throw new Error(message);
}
