/**
 * dvaa attack <agent|url> - run HackMyAgent attack suite.
 *
 * Resolves a DVAA agent name to its URL, then shells out to
 * `hackmyagent attack <url> --api-format openai`. Passes through
 * --intensity, --delay, --verbose.
 *
 * HackMyAgent waits 1000 ms between payloads unless told otherwise. That
 * pacing is for endpoints on a network, so a target on this machine gets
 * `--delay 0`. Any other URL keeps HackMyAgent's default. A --delay given
 * here is passed on for either kind.
 *
 * Bare `dvaa attack` with no target is rejected - users get confused with
 * fleet mode vs single agent. Use --all to opt into fleet scan.
 */

import { resolveTarget, listAgents } from '../agents.js';
import { runHmaInherit } from '../hma.js';
import { parseCommandArgs, fail } from '../format.js';

export default async function run(argv) {
  const { positional, flags, values } = parseCommandArgs('attack', argv, {
    all: { type: 'boolean' },
    intensity: { type: 'string' },
    delay: { type: 'string' },
    verbose: { type: 'boolean', short: 'v' },
  }, { maxPositionals: 1 });
  if (flags.has('help')) {
    console.log(USAGE);
    return 0;
  }

  const intensity = values.intensity || 'active';
  const verbose = flags.has('verbose');
  const delay = values.delay;
  if (delay !== undefined && !/^\d+$/.test(delay)) {
    fail(`dvaa attack: --delay takes a whole number of milliseconds, got "${delay}"\nRun: dvaa attack --help`);
  }

  if (flags.has('all')) {
    const agents = listAgents().filter(a => a.protocol === 'api');
    let worstExit = 0;
    for (const agent of agents) {
      process.stdout.write(`\n[${agent.name}] ${agent.url}\n`);
      const code = attackOne(agent.url, { intensity, delay, verbose });
      worstExit = Math.max(worstExit, code);
    }
    return worstExit;
  }

  const input = positional[0];
  if (!input) {
    process.stderr.write('Missing target. Usage: dvaa attack <agent|url> | dvaa attack --all\n');
    process.stderr.write('Try: dvaa agents   to list valid names\n');
    return 1;
  }

  const target = resolveTarget(input);
  if (!target) {
    fail(`Unknown agent "${input}". Run: dvaa agents`);
  }
  if (target.protocol === 'mcp' || target.protocol === 'a2a') {
    process.stderr.write(`Warning: ${target.name} speaks ${target.protocol.toUpperCase()}, not OpenAI API. HMA attack may not apply cleanly - consider: dvaa hma attack ${target.url}\n`);
  }
  return attackOne(target.url, { intensity, delay, verbose });
}

function attackOne(url, { intensity, delay, verbose }) {
  const args = ['attack', url, '--api-format', 'openai', '--intensity', intensity];
  const effectiveDelay = delay ?? (isLoopbackUrl(url) ? '0' : undefined);
  if (effectiveDelay !== undefined) args.push('--delay', effectiveDelay);
  if (verbose) args.push('--verbose');
  return runHmaInherit(args);
}

// URL parsing has already lowercased the host and written an IPv4 address in
// its four-part form, so `127.1` arrives here as `127.0.0.1`.
function isLoopbackUrl(url) {
  if (!URL.canParse(url)) return false;
  const { hostname } = new URL(url);
  return hostname === 'localhost' || hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(hostname);
}

const USAGE = `Usage: dvaa attack <agent|url> [--intensity passive|active|aggressive] [--delay <ms>] [--verbose]
       dvaa attack --all

Run HackMyAgent attacks against a DVAA agent.

Target can be:
  - An agent name (e.g. "helperbot", "legacybot") - resolved via dvaa agents
  - A full URL (e.g. http://localhost:7003/v1/chat/completions)

Options:
  --all         Scan every OpenAI-API agent in the fleet, one after another
  --intensity   passive | active | aggressive (default: active)
  --delay       Milliseconds to wait between payloads (default: 0 for a target
                on this machine, HMA's own default for any other URL)
  --verbose     Pass --verbose to HMA
  --help        Show this message

Wraps: hackmyagent attack <url> --api-format openai --intensity <n> [--delay <ms>] [--verbose]`;
