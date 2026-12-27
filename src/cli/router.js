/**
 * dvaa CLI dispatcher.
 *
 * Checks argv[0] against a known subcommand table. If matched, the command
 * module owns the process (runs, exits). Otherwise returns false and the
 * caller falls through to the server-start path in src/index.js.
 */

import runAgents from './commands/agents.js';
import runHealth from './commands/health.js';
import runAttack from './commands/attack.js';
import runLogs from './commands/logs.js';
import runScan from './commands/scan.js';
import runBenchmark from './commands/benchmark.js';
import runHma from './commands/hma.js';
import runTelemetry from './commands/telemetry.js';
import runDemo from './commands/demo.js';
import runChat from './commands/chat.js';
import * as tele from '@opena2a/telemetry';

const COMMANDS = {
  agents:    { run: runAgents,    summary: 'List DVAA agents with port, protocol, and security level.' },
  health:    { run: runHealth,    summary: 'Ping the DVAA dashboard and report fleet status.' },
  attack:    { run: runAttack,    summary: 'Run HackMyAgent attacks against a DVAA agent (or URL).' },
  logs:      { run: runLogs,      summary: 'Show recent attack log entries; --follow to tail.' },
  scan:      { run: runScan,      summary: 'Run HackMyAgent against a scenario fixture; --fix to remediate.' },
  benchmark: { run: runBenchmark, summary: 'Run the OASB-1 compliance benchmark against a directory (default: current).' },
  hma:       { run: runHma,       summary: 'Pass-through to the bundled HackMyAgent CLI.' },
  telemetry: { run: runTelemetry, summary: 'Inspect or toggle usage telemetry: on | off | status.' },
  demo:      { run: runDemo,      summary: 'Run a scripted AIM demo: aim-ab, flight, or repo (vulnerable vs AIM-secured agent).' },
  chat:      { run: runChat,      summary: 'Interactive REPL against a DVAA agent (default: researchbot-aim).' },
  // selftest runs src/browse.js; src/index.js dispatches it.
  selftest:  { run: null,         summary: 'Run the local DVAA agent fleet against the bundled payload mirror and report the pwn matrix.' },
  browse:    { run: null },  // deprecated alias for selftest; hidden (no summary) but still dispatched in index.js
};

export function isSubcommand(name) {
  return Object.prototype.hasOwnProperty.call(COMMANDS, name) && COMMANDS[name].run != null;
}

export function listCommands() {
  return Object.entries(COMMANDS)
    .filter(([, cmd]) => cmd.summary)
    .map(([name, cmd]) => ({ name, summary: cmd.summary }));
}

/**
 * `offline` is true when --offline came before the command word
 * (`dvaa --offline benchmark`), where the command's own argv does not hold it.
 * Each command receives it as `run(argv, { offline })`.
 */
export async function dispatch(argv, { offline = false } = {}) {
  const [name, ...rest] = argv;
  const cmd = COMMANDS[name];
  if (!cmd || !cmd.run) return false;

  // The telemetry subcommand inspects/toggles itself - don't track it
  // (would create awkward feedback like "command: telemetry, success: true"
  // on every status check).
  const trackable = name !== 'telemetry';
  const startedAt = trackable ? Date.now() : 0;
  // A subcommand that throws reports no event: the error propagates from here
  // and ends the process, so nothing below runs. docs/telemetry.md says so.
  const exitCode = await cmd.run(rest, { offline });
  if (trackable) {
    void tele.track(name, {
      // Exit 1 = scenario triggered (dvaa's job is to demonstrate the
      // attack, exit 1 signals "demo ran, attack landed"); exit >=2 is
      // a real crash. Matches @opena2a/telemetry.successFromExitCode
      // (post-0.2.0) which will replace this inline check once the
      // dep pin bumps.
      success: (exitCode ?? 0) <= 1,
      durationMs: Date.now() - startedAt,
    });
    // process.exit() does NOT trigger Node's beforeExit hook, so the SDK's
    // natural drain doesn't fire here. Flush explicitly so the in-flight
    // POST has time to land. flush() is bounded by the SDK's 2s per-event
    // timeout - never hangs the CLI longer than that.
    await tele.flush();
  }
  process.exit(exitCode ?? 0);
}
