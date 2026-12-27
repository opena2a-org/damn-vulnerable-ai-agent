/**
 * The scan behind test/port-publish-loopback.test.js (#129, #134, #148).
 *
 * DVAA's agents are vulnerable on purpose, so every `docker run` hint in this
 * repository publishes their ports on 127.0.0.1 only. A `-p` or `--publish`
 * value with no host address in front publishes on every host interface and
 * exposes the agents to the local network: `<port>:<port>`, a range
 * `<first>-<last>:<first>-<last>`, or a container port alone (`<port>`, which
 * docker maps to a random host port). The scan finds the flag after any
 * non-word character (so markdown or HTML markup does not hide it), with the
 * value after whitespace, after `=`, attached to the flag, or as the next
 * element of an argv array on the same line (`"-p", "<port>:<port>"`). A
 * container port alone counts only after `docker run`, `docker create`,
 * `docker compose run` or the podman equivalents in the same command on the
 * line, written with spaces or as argv-array elements, with any global options
 * before the subcommand (`docker --context remote run`), and only with
 * whitespace or `=` before it, because `-p <number>` is also an ordinary
 * option of ssh, nc, ps, mysql and dev servers. `&&`, `;` and `|` end the
 * command unless they sit inside a quoted argument after the subcommand. The
 * quoted script of `sh -c` or `bash -c` is the exception: a separator inside
 * it ends the command, because what follows is another command run inside the
 * container. A value that goes on with `-<digit>` is not a port: a date such
 * as `2026-10-07`, and also a three-part value such as `9000-9001-9002`, which
 * is therefore not flagged. A value that names a host is allowed, including
 * an explicit `0.0.0.0:` or `[::]:` written on purpose (DOCKER_README.md
 * documents one for lab use).
 *
 * Not covered: combined short options (`-dp 9000:9000`), `-P` and
 * `--publish-all`, the long syntax (`--publish published=9000,target=9000`), a
 * port held in a variable, a flag and its value on separate lines (a `\`
 * continuation or a multi-line argv array), bash arrays (`("-p" "9000:9000")`),
 * compose `ports:` entries, and a container port alone after `docker-compose
 * run`. Still flagged although it is not a publish: a lone `-p <number>` of a
 * command run inside the container on a `docker run` or `docker compose run`
 * line, when no separator inside an `sh -c` or `bash -c` script comes before
 * it (`docker run busybox nc -l -p <port>`, `docker compose run app nc -l -p
 * <port>`, `docker run busybox mkdir -p <year>`).
 *
 * The tree is walked with fs rather than `git ls-files` so the scan also runs
 * where .git is absent. Skipped: dependency and VCS directories, runtime state
 * the server or tools write into the checkout, CHANGELOG.md (it records past
 * hints as history), and the scenarios/<name>/vulnerable scanner fixture
 * trees.
 */

import fs from 'node:fs';
import path from 'node:path';

const SKIP_NAMES = new Set([
  'node_modules', '.git', '.worktrees', '.dvaa', '.dvaa-aim',
  '.hackmyagent-cache', '.hackmyagent-backup', 'coverage', 'dist', '.playwright-mcp',
]);
const SKIP_FILES = new Set(['CHANGELOG.md']);
const FIXTURE_TREE = 'vulnerable';

// `-p` or `--publish` after any non-word character, then a value that starts
// with a port number: after whitespace, `=` or nothing, or after the closing
// quote and comma of an argv-array element. The value is a port or range,
// optionally `:<port or range>`. The lookahead rejects a value that goes on as
// an IP address (127.0.0.1:..., also with escaped dots as in a regex), so a
// value with a host address in front does not match.
// It also rejects a value that goes on with `-<digit>`, such as the date in
// `mkdir -p 2026-10-07`: a port range is written `<first>-<last>`.
const ALL_INTERFACES = /(?<!\w)(?:-p|--publish)(?:\s+|=|["'`]\s*,\s*)?["'`]?(\d+(?:-\d+)?(?::\d+(?:-\d+)?)?)(?!\d|-\d|\\*\.\d)/g;

function isFixtureTree(rel) {
  const parts = rel.split(path.sep);
  return parts.length === 3 && parts[0] === 'scenarios' && parts[2] === FIXTURE_TREE;
}

// The text files to scan, as paths relative to `root`.
export function walk(root, dir = root, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_NAMES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full);
    if (entry.isDirectory()) {
      if (!isFixtureTree(rel)) walk(root, full, out);
    } else if (entry.isFile() && !SKIP_FILES.has(rel)) {
      out.push(rel);
    }
  }
  return out;
}

// A container port alone is a publish only as an option of `docker run`,
// `docker create`, `docker compose run` (or podman's), so it counts only when
// such a command precedes the flag on the line in the same command, and only
// with whitespace or `=` before the value (`-p1234` is mysql's password form).
// The line is split once into words and separators and walked with a small
// state machine, so the check is linear in the line length:
// - Words split on whitespace, `,`, `[`, `]`, `(` and `)`, so the argv-array
//   form (`"docker", ["run", "-p", "<port>"]`) reads like the shell form. Quote
//   characters are ignored when a word is compared.
// - `&&`, `;` and `|` end the command, except inside a quoted argument that
//   opens after the subcommand (`docker run -e "A=b;c"`). A quote opens only at
//   the start of a word, so the apostrophe in `won't` is not a quote.
// - The quoted word after `sh -c` or `bash -c` (also `/bin/sh -c`) on a run
//   line is a script, so a separator inside it ends the command like one
//   outside quotes: the words after it belong to another command.
// - Between `docker` or `podman` and the subcommand, a word starting with `-`
//   is a global option. Without `=`, it takes the next word as its value unless
//   that word starts with `-` or is the subcommand; a quoted value is taken
//   whole (`docker compose -f "a b.yml" run`).
const IDLE = 0;
const CMD = 1;
const SUB = 2;
const RUN = 3;
const CMD_WORD = /(?:^|\W)(?:docker|podman)\W*$/i;
const RUN_WORD = /^[^\w-]*(?:run|create)(?!\w)/i;
const SUB_WORD = /^[^\w-]*(?:compose|container)(?!\w)/i;
const WORD_BREAK = /[\s,[\]()]/;
const QUOTE_OPENS_AFTER = /[\s,[\]()=;|&]/;
const SHELL_WORD = /(?:^|\/)(?:ba)?sh$/;
const ATTACHED = /^(?:-p|--publish)["'`]?\d/;

function tokenize(line) {
  const tokens = [];
  const noClose = new Set();
  let span = null;
  let wordStart = -1;
  let wordQuoteEnd = -1;
  const flush = (end) => {
    if (wordStart < 0) return;
    const text = line.slice(wordStart, end).replace(/["'`]/g, '');
    tokens.push({ sep: false, start: wordStart, end, text, quoteEnd: wordQuoteEnd });
    wordStart = -1;
    wordQuoteEnd = -1;
  };
  for (let i = 0; i < line.length; i++) {
    if (span && i >= span.end) span = null;
    const c = line[i];
    let opened = -1;
    if (!span && (c === '"' || c === "'") && !noClose.has(c)
        && (i === 0 || QUOTE_OPENS_AFTER.test(line[i - 1]))) {
      const close = line.indexOf(c, i + 1);
      if (close < 0) noClose.add(c);
      else { span = { start: i, end: close + 1 }; opened = span.end; }
    }
    const pair = c === '&' && line[i + 1] === '&';
    if (WORD_BREAK.test(c)) {
      flush(i);
    } else if (c === ';' || c === '|' || pair) {
      flush(i);
      tokens.push({ sep: true, start: i, end: i + (pair ? 2 : 1), spanStart: span ? span.start : -1 });
      if (pair) i++;
    } else if (wordStart < 0) {
      wordStart = i;
      wordQuoteEnd = opened;
    }
  }
  flush(line.length);
  return tokens;
}

// For each token, whether a docker or podman run subcommand precedes it in the
// same command.
function runStates(tokens) {
  const inRun = new Array(tokens.length).fill(false);
  let state = IDLE;
  let runEnd = -1;
  let scriptStart = -1;
  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    inRun[k] = state === RUN;
    if (tok.sep) {
      const quoted = tok.spanStart >= runEnd && tok.spanStart !== scriptStart;
      if (!(state === RUN && quoted)) state = IDLE;
      continue;
    }
    if (state === RUN) {
      const prev = tokens[k - 1];
      const next = tokens[k + 1];
      if (tok.text === '-c' && !prev.sep && SHELL_WORD.test(prev.text)
          && next && !next.sep && next.quoteEnd >= 0) {
        scriptStart = next.start;
      }
      continue;
    }
    const w = tok.text;
    if (CMD_WORD.test(w)) { state = CMD; continue; }
    if (state === CMD || state === SUB) {
      if (w.startsWith('-')) {
        const next = tokens[k + 1];
        if (!w.includes('=') && next && !next.sep && !next.text.startsWith('-')
            && !RUN_WORD.test(next.text)) {
          const valueEnd = next.quoteEnd >= 0 ? next.quoteEnd : next.end;
          while (k + 1 < tokens.length && tokens[k + 1].start < valueEnd) inRun[++k] = false;
        }
        continue;
      }
      if (RUN_WORD.test(w)) { state = RUN; runEnd = tok.end; scriptStart = -1; continue; }
      if (state === CMD && SUB_WORD.test(w)) { state = SUB; continue; }
    }
    state = IDLE;
  }
  return inRun;
}

// Returns a function that tells whether the character at an index is part of a
// token in the run context; an index between two tokens is not. Indexes must be
// asked for in ascending order, which keeps the walk linear.
export function runLookup(line) {
  const tokens = tokenize(line);
  const inRun = runStates(tokens);
  let k = 0;
  return (index) => {
    while (k < tokens.length && tokens[k].end <= index) k++;
    return k < tokens.length && tokens[k].start <= index && inRun[k];
  };
}

// The port values on one line that publish with no host address in front.
export function findHits(text) {
  let inRunAt = null;
  const loneIsPublish = (m) => {
    if (ATTACHED.test(m[0])) return false;
    inRunAt ??= runLookup(text);
    return inRunAt(m.index);
  };
  return [...text.matchAll(ALL_INTERFACES)]
    .filter((m) => m[1].includes(':') || loneIsPublish(m))
    .map((m) => m[1]);
}
