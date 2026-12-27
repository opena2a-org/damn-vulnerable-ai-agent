/**
 * Port-publish hints bind to loopback (#129, #134, #148).
 *
 * DVAA's agents are vulnerable on purpose, so every `docker run` hint in this
 * repository publishes their ports on 127.0.0.1 only. The scan that finds a
 * `-p` or `--publish` value with no host address in front lives in
 * scripts/port-publish-scan.mjs, which also says what it covers, what it does
 * not, and which files it skips. These tests pin the scan on single lines and
 * then run it over the tree.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findHits, runLookup, walk } from '../scripts/port-publish-scan.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the pattern flags a publish with no host address in the forms it covers', () => {
  // Built at run time so these lines do not trip the scan below.
  const p = '-p';
  const pub = `-${p}ublish`;
  const bt = '`';
  const cases = [
    [`docker run ${p} 9000:9000 opena2a/dvaa`, '9000:9000'],
    [`Or: docker run ${p} 7001-7008:7001-7008 opena2a/dvaa`, '7001-7008:7001-7008'],
    [`"${p} 7010-7013:7010-7013 "`, '7010-7013:7010-7013'],
    [`docker run ${pub}=9000:9000 opena2a/dvaa`, '9000:9000'],
    [`docker run ${pub} 9000:9000 opena2a/dvaa`, '9000:9000'],
    // A container port alone: docker picks a random host port on every interface.
    [`docker run ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker run ${pub}=9000 opena2a/dvaa`, '9000'],
    [`docker run ${p} 9000/tcp opena2a/dvaa`, '9000'],
    [`podman run ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker create ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker container run ${pub}=9000 opena2a/dvaa`, '9000'],
    // A mapping followed by punctuation or prose.
    [`docker run ${p} 9000:9000: the agent answers on 9000`, '9000:9000'],
    [`a ${p} 9000:9000-style mapping`, '9000:9000'],
    // A value attached to the flag.
    [`docker run ${p}9000:9000 opena2a/dvaa`, '9000:9000'],
    [`docker run ${p}=9000:9000 opena2a/dvaa`, '9000:9000'],
    // The flag after markup or punctuation.
    [`Use **${p} 9000:9000** here.`, '9000:9000'],
    [`<code>${p} 9000:9000</code>`, '9000:9000'],
    [`[${p} 9000:9000]`, '9000:9000'],
    [`|${p} 9000:9000|`, '9000:9000'],
    [`Publish it with docker run ${p} 9000.`, '9000'],
    // The argv-array form.
    [`spawn("docker", ["run", "${p}", "9000:9000", "opena2a/dvaa"])`, '9000:9000'],
    [`subprocess.run(['docker', 'run', '${pub}', '7001-7008:7001-7008'])`, '7001-7008:7001-7008'],
    [`["run", "${p}9000:9000"]`, '9000:9000'],
    // A container port alone after global options, compose run, in argv form,
    // or after a quoted argument that holds `;` or `|` (#144).
    [`docker --context remote run ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker -H tcp://host:2375 run ${p} 9000 opena2a/dvaa`, '9000'],
    [`podman --remote run ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker compose run ${p} 9000 dvaa`, '9000'],
    [`spawn("docker", ["run", "${p}", "9000"])`, '9000'],
    [`execFile('docker',['run','${p}','9000'])`, '9000'],
    [`docker run -e "A=b;c" ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker run --label 'a|b' ${p} 9000 opena2a/dvaa`, '9000'],
    // A quote also opens after `=` inside a word (#148).
    [`docker run -e A="b;c" ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker run --label=a='b|c' ${p} 9000 opena2a/dvaa`, '9000'],
    // A separator inside an ANSI-C quoted value, after an escaped quote, or
    // inside a backtick argument does not end the command (#148).
    [`docker run -e $'a;b' ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker run -e A=$'a\\';b|c' ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker run -e $"a;b" ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker run -e "a\\"b;c" ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker run -e "a\\\\" -e "b;c" ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker run -e ${bt}a;b${bt} ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker run -e A=${bt}cat f | tr a b${bt} ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker run -e "A=${bt}a;b${bt}" ${p} 9000 opena2a/dvaa`, '9000'],
    [`spawn("docker", ["run", "-e", "a\\"b;c", "${p}", "9000"])`, '9000'],
    // Backticks around a whole command are an inline code span, not a quoted
    // argument: a lone port inside is flagged, also after each form above.
    [`Run ${bt}docker run ${p} 9000 opena2a/dvaa${bt} to start it.`, '9000'],
    [`${bt}docker run ${p} 9000 opena2a/dvaa${bt}`, '9000'],
    [`${bt}docker run -e $'a;b' ${p} 9000 opena2a/dvaa${bt}`, '9000'],
    [`${bt}docker run -e "a\\"b;c" ${p} 9000 opena2a/dvaa${bt}`, '9000'],
    [`${bt}docker run -e ${bt}a;b${bt} ${p} 9000 opena2a/dvaa${bt}`, '9000'],
    [`Run ${bt}${bt}docker run -e ${bt}a;b${bt} ${p} 9000 opena2a/dvaa${bt}${bt} to start it.`, '9000'],
    // A global-option value in ANSI-C quotes is taken whole.
    [`docker --context $'my ctx' run ${p} 9000 opena2a/dvaa`, '9000'],
    // A quoted global-option value is taken whole; an option never takes
    // another option as its value.
    [`docker --context "remote" run ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker compose -f "a b.yml" run ${p} 9000 dvaa`, '9000'],
    [`docker --debug --context remote run ${p} 9000 opena2a/dvaa`, '9000'],
    [`docker -H tcp://docker-host:2375 run ${p} 9000 opena2a/dvaa`, '9000'],
    // A publish before an `sh -c` or `bash -c` script, and a run inside one (#148).
    [`docker run ${p} 9000 img sh -c "a; b"`, '9000'],
    [`docker run img sh -c "a; docker run ${p} 9000 img"`, '9000'],
    // A quoted argument of another command keeps the run context.
    [`docker run img echo "a; b" ${p} 9000`, '9000'],
  ];
  for (const [line, value] of cases) {
    assert.deepEqual(findHits(line), [value], `not flagged as it should be: ${line}`);
  }
});

test('the pattern passes a publish that names a host address', () => {
  const lines = [
    'docker run -p 127.0.0.1:9000:9000 opena2a/dvaa',
    'docker run -p 127.0.0.1:7001-7008:7001-7008 opena2a/dvaa',
    'docker run --publish=127.0.0.1:9000:9000 opena2a/dvaa',
    'spawn("docker", ["run", "-p", "127.0.0.1:9000:9000", "opena2a/dvaa"])',
    '/docker run --rm -p 127\\.0\\.0\\.1:9000:9000 opena2a\\/dvaa/',
    // An explicit all-interfaces host is a deliberate choice, not an omission.
    'docker run -p 0.0.0.0:9000:9000 opena2a/dvaa',
    'docker run -p [::]:9000:9000 opena2a/dvaa',
    'mkdir -p 2026-10-07',
  ];
  for (const line of lines) {
    assert.deepEqual(findHits(line), [], `flagged but names a host: ${line}`);
  }
});

test('the pattern passes -p <number> options that are not a docker or podman run publish', () => {
  const lines = [
    'ssh -p 2222 user@host',
    'nc -l -p 4444',
    'ps -p 1234',
    'next dev -p 3000',
    'docker exec db mysql -uroot -p1234',
    'docker run --rm mysql:8 mysql -uroot -p1234',
    'docker exec web ps -p 1',
    'docker compose -p 2026 up',
    'docker run --rm opena2a/dvaa && ssh -p 2222 user@host',
    'docker run --rm opena2a/dvaa; ssh -p 2222 user@host',
    'docker run --rm opena2a/dvaa | nc -l -p 4444',
    // A date is not a port range (#144).
    'docker run --rm busybox mkdir -p 2026-10-07',
    // A separator is never the value of a global option.
    'docker --version && run -p 3000',
    // An apostrophe inside a word does not open a quote.
    "docker run img won't stop; it's fine, ssh -p 2222 user@host",
    // A separator inside a quote that opened before the subcommand still counts,
    // as does one after a quote that never closes.
    'echo "docker run --rm img; ssh -p 2222 user@host"',
    'docker run -e "unclosed; ssh -p 2222 user@host',
    // A separator inside the quoted script of `sh -c` or `bash -c` ends the
    // run context (#148).
    'docker run img sh -c "a; ssh -p 2222 h"',
    'docker run img bash -c "x | nc -l -p 4444"',
    "docker run img sh -c 'a && ssh -p 2222 h'",
    'docker run -e "A=b;c" img /bin/sh -c "a; ssh -p 2222 h"',
    'docker compose run app bash -c "x | nc -l -p 4444"',
    'spawn("docker", ["run", "img", "sh", "-c", "a; ssh -p 2222 h"])',
    // The command is the whole word `docker` or `podman`, or ends in it after a
    // non-word character (#148).
    'mydocker run -p 3000',
    'dockerfile run -p 3000',
    'docker-lint run -p 3000',
    // The subcommand starts with the whole word `run` or `create`, with no
    // hyphen in front.
    'docker prerun -p 3000',
    'docker pre-run -p 3000',
    'docker **--run** -p 3000',
    'docker runner -p 3000',
    'docker precreate -p 3000',
    'docker created -p 3000',
    // `compose` or `container` counts only as a whole word and only as the first
    // word after `docker` and its global options; any other word ends the command.
    'docker precompose run -p 3000',
    'docker composer run -p 3000',
    'docker compose container run -p 3000',
    'docker exec compose run -p 3000',
    'docker exec app run -p 3000',
    'compose run -p 3000',
    // With the ANSI-C, escaped-quote and backtick forms (#148), a separator
    // outside the quoted argument, or after one that never closes, ends the
    // command.
    "docker run -e $'a;b' img; ssh -p 2222 user@host",
    "docker run -e $'unclosed; ssh -p 2222 user@host",
    "docker run -e $'a\\'; ssh -p 2222 user@host",
    'docker run -e "a\\"b" img; ssh -p 2222 user@host',
    'docker run -e "a\\"; ssh -p 2222 user@host',
    'docker run -e "a\\\\"; ssh -p 2222 user@host',
    'docker run -e `a;b` img; ssh -p 2222 user@host',
    'docker run -e `unclosed; ssh -p 2222 user@host',
    'docker run -e "a `b" img; ssh -p 2222 user@host',
    // Backticks around a whole command are an inline code span: a separator
    // between them, or after them, still ends the command.
    '`docker run --rm img; ssh -p 2222 user@host`',
    'Run `docker run --rm img; ssh -p 2222 user@host` there.',
    'Run `docker run --rm img`; then ssh -p 2222 user@host',
    'Run `docker run --rm img` | `nc -l -p 4444`',
    '`docker run -e `a;b` img; ssh -p 2222 user@host`',
    "`docker run -e $'a;b' img && ssh -p 2222 user@host`",
    '``docker run --rm img; ssh -p 2222 user@host``',
  ];
  for (const line of lines) {
    assert.deepEqual(findHits(line), [], `flagged but is not a container publish: ${line}`);
  }
});

test('the run context covers the words after the subcommand, not the gaps between them', () => {
  const line = 'docker run  --rm  img';
  const inRunAt = runLookup(line);
  const expected = [
    [line.indexOf('docker'), false],
    [line.indexOf('run'), false],
    [line.indexOf('--rm') - 1, false],
    [line.indexOf('--rm'), true],
    [line.indexOf('img') - 1, false],
    [line.indexOf('img'), true],
    [line.length, false],
  ];
  for (const [index, want] of expected) {
    assert.equal(inRunAt(index), want, `wrong run context at index ${index} of: ${line}`);
  }
});

test('the check stays fast on long adversarial lines', () => {
  const size = 200 * 1024;
  const fill = (head, unit, tail) => head + unit.repeat(Math.ceil(size / unit.length)) + tail;
  const p = '-p';
  const lines = [
    // Global options in argv form, the shape that made a regex backtrack.
    fill('"docker"', ', "-a", "b"', `, "${p}", "9000"`),
    fill('docker', ' -a b', ` run ${p} 9000`),
    // Many lone ports after one run.
    fill('docker run', ` ${p} 9000`, ''),
    fill('', `docker run -e "a;" ${p} 9000 `, ''),
    // Quoted arguments that nest or never close (#148).
    fill('docker run', ' `a', `; ssh ${p} 2222 host`),
    fill('docker run', ' `a `b;c` d`', ` ${p} 9000`),
    fill('docker run -e `a', ' "b `c;"', `; ssh ${p} 2222 host`),
    fill('docker run', ` -e $'a\\';' -e "b\\";"`, ` ${p} 9000`),
    fill('docker run -e "a', '\\"', `; ssh ${p} 2222 host`),
    fill('docker run', " $'a\\'", `; ssh ${p} 2222 host`),
    fill('docker run -e `a', ' ; |', ` ssh ${p} 2222 host`),
  ];
  for (const line of lines) {
    const t = performance.now();
    findHits(line);
    const ms = performance.now() - t;
    assert.ok(ms < 2000, `${ms.toFixed(0)} ms on a ${line.length}-byte line starting ${line.slice(0, 30)}`);
  }
});

test('the walk reaches the example scripts and skips the scanner fixtures', () => {
  const files = walk(REPO_ROOT);
  assert.ok(files.includes(path.join('scenarios', 'examples', 'README.md')), 'scenarios/examples/README.md not walked');
  assert.ok(files.includes(path.join('src', 'dashboard', 'server.js')), 'src/dashboard/server.js not walked');
  const scenariosDir = path.join(REPO_ROOT, 'scenarios');
  const withFixtures = fs.readdirSync(scenariosDir)
    .filter((name) => fs.existsSync(path.join(scenariosDir, name, 'vulnerable')));
  assert.ok(withFixtures.length > 0, 'no scenarios/<name>/vulnerable tree on disk');
  const walkedFixtures = files.filter((f) => /^scenarios[\\/][^\\/]+[\\/]vulnerable[\\/]/.test(f));
  assert.deepEqual(walkedFixtures, [], 'fixture files were walked');
});

test('no text file publishes a container port without a host address', () => {
  const hits = [];
  for (const rel of walk(REPO_ROOT)) {
    const buf = fs.readFileSync(path.join(REPO_ROOT, rel));
    if (buf.includes(0)) continue; // binary
    buf.toString('utf8').split('\n').forEach((line, i) => {
      for (const value of findHits(line)) hits.push(`${rel}:${i + 1}: -p ${value}`);
    });
  }
  assert.deepEqual(hits, [], `use -p 127.0.0.1:<port>:<port> instead:\n${hits.join('\n')}`);
});
