/**
 * dvaa benchmark [path] - run the OASB-1 compliance benchmark against a
 * directory (default: the caller's current directory). It scans files on
 * disk, not a running agent. Delegates to
 * `hackmyagent secure <path> --benchmark oasb-1 --level <L>`.
 *
 * HackMyAgent ends its report with the command for the next level. It is told
 * to name it as `dvaa hma secure ...`, a command a dvaa user has.
 *
 * With --offline, before or after the command word, HackMyAgent also gets
 * --static-only. Its default scan adds a semantic pass that downloads a
 * classifier model from huggingface.co when the model is not cached;
 * --static-only leaves that pass out. The run says so in one line: on stdout
 * before the report, or on stderr with --json so that stdout stays one JSON
 * document.
 */

import fs from 'node:fs';
import path from 'node:path';
import { runHmaInherit, DVAA_HMA_PREFIX } from '../hma.js';
import { parseCommandArgs } from '../format.js';
import { OFFLINE_FLAG } from '../../offline.js';

export const OFFLINE_SCANNER_FLAG = '--static-only';
export const OFFLINE_NOTICE =
  `Offline mode (${OFFLINE_FLAG}): HackMyAgent runs with ${OFFLINE_SCANNER_FLAG}, static checks only. `
  + 'The semantic pass is left out, so no classifier model is downloaded from huggingface.co.';

// HackMyAgent runs synchronously and writes to the same descriptors, so the
// line is written synchronously too, and is out before the report starts.
function writeLine(stream, line) {
  try {
    fs.writeSync(stream.fd, `${line}\n`);
  } catch {
    stream.write(`${line}\n`);
  }
}

export default async function run(argv, { offline = false } = {}) {
  const { positional, flags, values } = parseCommandArgs('benchmark', argv, {
    level: { type: 'string' },
    json: { type: 'boolean' },
  }, { maxPositionals: 1 });
  if (flags.has('help')) {
    console.log(USAGE);
    return 0;
  }

  const level = (values.level || 'L1').toUpperCase();
  if (!['L1', 'L2', 'L3'].includes(level)) {
    process.stderr.write(`Invalid level "${level}". Use L1, L2, or L3.\n`);
    return 1;
  }

  const target = positional[0] || process.cwd();
  // Reported here, before HackMyAgent runs: HackMyAgent prints the same error
  // and then its "Scanned with" trailer, though it scanned nothing.
  if (!fs.existsSync(target)) {
    process.stderr.write(`Error: Directory '${path.resolve(target)}' does not exist.\n`);
    return 1;
  }
  const hmaArgs = ['secure', target, '--benchmark', 'oasb-1', '--level', level];
  if (flags.has('json')) hmaArgs.push('--format', 'json');

  // `dvaa --offline benchmark` arrives as `offline`, `dvaa benchmark --offline`
  // as the flag.
  if (offline || flags.has('offline')) {
    hmaArgs.push(OFFLINE_SCANNER_FLAG);
    writeLine(flags.has('json') ? process.stderr : process.stdout, OFFLINE_NOTICE);
  }

  return runHmaInherit(hmaArgs, { cliPrefix: DVAA_HMA_PREFIX });
}

const USAGE = `Usage: dvaa benchmark [path] [--level L1|L2|L3] [--json]

Run the OASB-1 infrastructure compliance benchmark against a target directory.

Arguments:
  path         Directory to scan (default: current directory)

Options:
  --level L    OASB-1 level: L1 (essential) | L2 (standard) | L3 (hardened).
               Default: L1.
  --json       Emit HMA's JSON format instead of human-readable output.
  --offline    Static checks only: HackMyAgent gets --static-only, so it
               downloads no classifier model from huggingface.co. A line of
               the output says so. Same as: dvaa --offline benchmark
  --help       Show this message

Wraps: hackmyagent secure <path> --benchmark oasb-1 --level <L>
Same as: dvaa hma secure <path> --benchmark oasb-1 --level <L>
With --offline, both end with --static-only.`;
