/**
 * The Telemetry page (docs/telemetry.md) is a privacy disclosure: its "Sent"
 * list has to name what the code sends. These checks pin that list to the code
 * it describes, so a new dashboard action, a new subcommand or a new event
 * kind cannot ship without the page saying so. The section used to be in the
 * README, which now holds one line about telemetry and a link to the page;
 * test/readme-front-door.test.js holds that line.
 *
 * Network-free: reads docs/telemetry.md and imports the dashboard allowlist
 * and the command table. Nothing here initialises the telemetry SDK.
 */

import test from 'node:test';
import assert from 'node:assert';
import { USER_ACTIONS } from '../src/telemetry/actions.js';
import { listCommands } from '../src/cli/router.js';
import { PAGES, readPage } from '../test-support/readme-pages.js';

/** The text of the page from its "# Telemetry" heading up to the next "# " or "## " heading. */
function telemetrySection() {
  const page = '\n' + readPage('telemetry');
  const start = page.indexOf('\n# Telemetry\n');
  assert.ok(start >= 0, `${PAGES.telemetry} should have a "# Telemetry" section`);
  const body = page.slice(start + 1);
  const next = body.search(/\n##? /);
  return next >= 0 ? body.slice(0, next) : body;
}

/** True when the section names `name` in code font, with or without a `dvaa ` prefix. */
function names(section, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('`(dvaa )?' + escaped + '`').test(section);
}

test('docs/telemetry.md names each dashboard action in the telemetry allowlist', () => {
  const section = telemetrySection();
  assert.ok(USER_ACTIONS.length > 0, 'the allowlist should not be empty');
  for (const { name } of USER_ACTIONS) {
    assert.ok(
      names(section, name),
      `docs/telemetry.md should name the dashboard action \`${name}\` from src/telemetry/actions.js; update the "Sent" list when the allowlist changes`,
    );
  }
});

test('docs/telemetry.md names each kind of event DVAA sends under its own tool name', () => {
  const section = telemetrySection();
  // @opena2a/telemetry builds start(), track() ("command") and error() events.
  // DVAA uses the first two only: a subcommand that throws builds no event
  // (test/telemetry-throwing-subcommand.test.js), so the page lists no
  // `error` event and says that such a run sends nothing.
  for (const kind of ['start', 'command']) {
    assert.ok(names(section, kind), `docs/telemetry.md should name the \`${kind}\` event`);
  }
  assert.ok(!names(section, 'error'), 'docs/telemetry.md should not list an `error` event: DVAA sends none');
  assert.match(
    section,
    /sends nothing: one that throws/,
    'docs/telemetry.md should say that a subcommand run that throws sends nothing',
  );
});

test('docs/telemetry.md says whether each dispatched subcommand sends an event', () => {
  const section = telemetrySection();
  // src/cli/router.js tracks every subcommand it dispatches except `telemetry`;
  // `selftest` is dispatched by src/index.js without tracking. The page has
  // to say which is which, so each listed name must appear in the section.
  const commands = listCommands();
  assert.ok(commands.length > 0, 'the command table should not be empty');
  for (const { name } of commands) {
    assert.ok(
      names(section, name),
      `docs/telemetry.md should say whether \`dvaa ${name}\` sends an event; update the "Sent" list when a subcommand is added`,
    );
  }
});

test('docs/telemetry.md says the Registry records the IP address of a request', () => {
  const section = telemetrySection();
  // The policy at opena2a.org/telemetry: an event has no IP field, and the
  // Registry records the address each request came from. The page must not
  // say the address is thrown away.
  assert.ok(
    !/discards? the IP|\bno IPs\b|IP (address )?is (discarded|not (stored|recorded|kept))/i.test(section),
    'docs/telemetry.md should not say the IP address is discarded or not collected',
  );
  assert.match(section, /Events carry no IP field/, 'docs/telemetry.md should say events carry no IP field');
  assert.match(
    section,
    /Registry records the IP address/,
    'docs/telemetry.md should say the Registry records the IP address of each request',
  );
  assert.ok(
    section.includes('https://opena2a.org/telemetry'),
    'docs/telemetry.md should link the policy page',
  );
});
