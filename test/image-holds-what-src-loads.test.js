/**
 * The container image and the npm package hold every file the shipped code
 * loads.
 *
 * The Dockerfile copies named paths into the image, and `.npmignore` leaves
 * paths out of the npm package. A module under src/ that loads a file from
 * outside src/ runs only where that file was shipped beside it: `dvaa selftest
 * --claims` (src/browse.js) loads scripts/aim-claims.mjs, which loads
 * scripts/aim-arms.mjs and reads two JSON files.
 *
 * What is read:
 * - The COPY and ADD lines of the Dockerfile, with WORKDIR and `.dockerignore`,
 *   give the path every repository file has in the image.
 * - `npm pack --dry-run --offline`, which reads `.npmignore`, packs nothing and
 *   opens no connection, gives the files of the npm package.
 * - Every non-test file under src/ is read for the files it loads: `import` and
 *   `export ... from` statements, `import()` and `require()` calls with a
 *   string, `new URL('<path>', import.meta.url)`, and `path.join` or
 *   `path.resolve` calls that start at the file's own directory (`__dirname`,
 *   or a constant made from it) and go on with strings. Comments, strings and
 *   template text are not read as code. A module reached this way outside src/
 *   is read the same way, so what it loads is held too.
 *
 * A load passes when its target is in the image at the path the loading file
 * asks for, counted from where that file sits in the image, and is in the npm
 * package. A path that is a directory passes when the image and the package
 * hold a file under it. A failure names the file and the line of the load. A
 * file that is not in the image is reported once, at the load that reaches
 * it, and not again for each file it loads in turn.
 *
 * Not read: a package name (it is in node_modules), a `node:` module, and a
 * path that does not exist in the repository when it is built from a
 * directory (a file the program writes when it runs). An `import()` or
 * `require()` whose argument is not one string fails, because its target
 * cannot be read.
 *
 * The last tests put the files of the COPY lines in a scratch directory laid
 * out as the image is, and run `dvaa selftest --claims` there.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const posix = path.posix;
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_NAMES = new Set(['node_modules', '.git', '.worktrees']);
const MODULE = /\.(?:js|mjs|cjs)$/;
const TEST_FILE = /\.test\.(?:js|mjs|cjs)$/;

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-image-files-test-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** Every file under `root`, as a path with forward slashes. */
function repoFiles(root, dir = '', out = []) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (SKIP_NAMES.has(entry.name)) continue;
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) repoFiles(root, rel, out);
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The image: which repository file sits at which path.

function globToRegExp(glob) {
  const body = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\/?/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '.*');
  return new RegExp(`^${body}$`);
}

/** The path and every directory above it: a pattern that names a directory covers what is in it. */
function withParents(file) {
  const parts = file.split('/');
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

/** `.dockerignore` as docker reads it: patterns from the context root, the last match decides. */
function dockerIgnores(text) {
  const rules = text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map((line) => {
    const keep = line.startsWith('!');
    const pattern = (keep ? line.slice(1) : line).replace(/^\.?\//, '').replace(/\/$/, '');
    return { keep, re: globToRegExp(pattern) };
  });
  return (file) => {
    let ignored = false;
    for (const { keep, re } of rules) {
      if (withParents(file).some(p => re.test(p))) ignored = !keep;
    }
    return ignored;
  };
}

/** Dockerfile instructions, with continuation lines joined and comments dropped. */
function instructions(dockerfile) {
  const out = [];
  let current = '';
  for (const raw of dockerfile.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.endsWith('\\')) { current += `${line.slice(0, -1)} `; continue; }
    out.push((current + line).trim());
    current = '';
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/**
 * Map of image path to repository file, from the COPY and ADD lines of the
 * last build stage. A copy from another stage or from a URL adds no
 * repository file.
 */
function imageFiles({ dockerfile, dockerignore = '', files }) {
  const ignored = dockerIgnores(dockerignore);
  const context = files.filter(f => !ignored(f));
  let workdir = '/';
  let image = new Map();
  for (const line of instructions(dockerfile)) {
    const [, word, rest = ''] = /^(\S+)\s*(.*)$/s.exec(line);
    const instruction = word.toUpperCase();
    if (instruction === 'FROM') { workdir = '/'; image = new Map(); continue; }
    if (instruction === 'WORKDIR') { workdir = posix.resolve(workdir, rest.replace(/^["']|["']$/g, '')); continue; }
    if (instruction !== 'COPY' && instruction !== 'ADD') continue;

    let args = rest.trim();
    const flags = [];
    for (let m; (m = /^(--\S+)\s+/.exec(args));) { flags.push(m[1]); args = args.slice(m[0].length); }
    if (flags.some(f => f.startsWith('--from'))) continue;
    const words = args.startsWith('[') ? JSON.parse(args) : args.split(/\s+/);
    const dest = words.pop();
    const sources = words.filter(w => !/^[a-z][a-z0-9+.-]*:\/\//i.test(w));
    const destPath = posix.resolve(workdir, dest);

    for (const source of sources) {
      const pattern = globToRegExp(posix.normalize(source).replace(/\/$/, ''));
      const wholeContext = pattern.source === '^\\.$';
      for (const file of context) {
        // The longest matching path first: the file itself, or a directory above it.
        const match = wholeContext ? '' : withParents(file).reverse().find(p => pattern.test(p));
        if (match === undefined) continue;
        const isFile = match === file;
        const destIsDir = dest.endsWith('/') || dest === '.' || sources.length > 1 || /[*?[]/.test(source) || !isFile;
        const target = isFile
          ? (destIsDir ? posix.join(destPath, posix.basename(file)) : destPath)
          : posix.join(destPath, match === '' ? file : file.slice(match.length + 1));
        image.set(target, file);
      }
    }
  }
  return image;
}

// ---------------------------------------------------------------------------
// The source: what a file loads.

const REGEX_BEFORE = new Set([...'(,=:[!&|?{};+-*%<>~^']);
const REGEX_AFTER_WORD = /(?:^|[^\w$.])(?:return|typeof|case|in|of|void|delete|throw|new|else|do|yield|await)$/;

/**
 * The text with the inside of every comment, string, template and regular
 * expression turned to spaces. Quotes stay, line breaks stay, and every
 * character keeps its place, so a match in the result is read from the source
 * at the same position.
 */
function maskNonCode(text) {
  const out = text.split('');
  const blank = (i) => { if (out[i] !== '\n') out[i] = ' '; };
  const stack = []; // open `${` of a template: the brace depth to return at
  let depth = 0;
  let last = ''; // the last character of code that is not a space
  let i = 0;

  const template = () => {
    // i is just past the opening backtick or the closing brace of `${...}`.
    while (i < text.length) {
      if (text[i] === '\\') { blank(i); blank(i + 1); i += 2; continue; }
      if (text[i] === '`') { i += 1; last = '`'; return; }
      if (text[i] === '$' && text[i + 1] === '{') { stack.push(depth); depth += 1; i += 2; last = '{'; return; }
      blank(i);
      i += 1;
    }
  };

  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') { blank(i); i += 1; }
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      while (i < stop) { blank(i); i += 1; }
    } else if (c === '"' || c === "'") {
      i += 1;
      while (i < text.length && text[i] !== c && text[i] !== '\n') {
        if (text[i] === '\\') { blank(i); i += 1; }
        blank(i);
        i += 1;
      }
      i += 1;
      last = c;
    } else if (c === '`') {
      i += 1;
      template();
    } else if (c === '/' && (last === '' || REGEX_BEFORE.has(last) || REGEX_AFTER_WORD.test(text.slice(Math.max(0, i - 12), i).trimEnd()))) {
      i += 1;
      let inClass = false;
      while (i < text.length && text[i] !== '\n' && (inClass || text[i] !== '/')) {
        if (text[i] === '\\') { blank(i); i += 1; } else if (text[i] === '[') inClass = true; else if (text[i] === ']') inClass = false;
        blank(i);
        i += 1;
      }
      i += 1;
      last = '/';
    } else {
      if (c === '{') depth += 1;
      if (c === '}') {
        depth -= 1;
        if (stack.length && stack[stack.length - 1] === depth) { stack.pop(); i += 1; template(); continue; }
      }
      if (!/\s/.test(c)) last = c;
      i += 1;
    }
  }
  return out.join('');
}

const STRING = String.raw`(['"\`])( *)\1`;
const NOT_A_MEMBER = String.raw`(?<![.\w$])`;
const OWN_DIR = String.raw`path\s*\.\s*dirname\s*\(\s*fileURLToPath\s*\(\s*import\s*\.\s*meta\s*\.\s*url\s*\)\s*\)`;
const SPECIFIERS = [
  new RegExp(String.raw`${NOT_A_MEMBER}(?:import|export)\b[^'"\`;()=]*?\bfrom\s*${STRING}`, 'g'),
  new RegExp(String.raw`${NOT_A_MEMBER}import\s*${STRING}`, 'g'),
  new RegExp(String.raw`${NOT_A_MEMBER}import\s*\(\s*${STRING}\s*[,)]`, 'g'),
  new RegExp(String.raw`${NOT_A_MEMBER}require(?:\s*\.\s*resolve)?\s*\(\s*${STRING}\s*[,)]`, 'g'),
  new RegExp(String.raw`\bnew\s+URL\s*\(\s*${STRING}\s*,\s*import\s*\.\s*meta\s*\.\s*url\s*\)`, 'g'),
];
const CALLS = new RegExp(String.raw`${NOT_A_MEMBER}(import|require)\s*\(`, 'g');
const PATH_CALL = new RegExp(String.raw`(?:\bconst\s+([\w$]+)\s*=\s*)?\bpath\s*\.\s*(?:join|resolve)\s*\(\s*(${OWN_DIR}|[\w$]+)`, 'g');
const DIR_CONST = new RegExp(String.raw`\bconst\s+([\w$]+)\s*=\s*${OWN_DIR}`, 'g');
const NEXT_STRING = new RegExp(String.raw`\s*,\s*${STRING}`, 'y');

/**
 * What the module `file` of the repository at `root` loads:
 * `{ line, text, target }` with `target` a repository path, or `{ line, text,
 * problem }` when the load cannot be held.
 */
function loadsOf(root, file) {
  const source = fs.readFileSync(path.join(root, file), 'utf-8');
  const code = maskNonCode(source);
  const dir = posix.dirname(file);
  const lineOf = index => source.slice(0, index).split('\n').length;
  const shown = (from, to) => source.slice(from, to).replace(/\s+/g, ' ').trim();
  const exists = rel => fs.existsSync(path.join(root, rel));
  const loads = [];

  const literalCalls = new Set();
  for (const re of SPECIFIERS) {
    for (const m of code.matchAll(re)) {
      literalCalls.add(m.index);
      const at = m.index + m[0].lastIndexOf(m[1] + m[2] + m[1]) + 1;
      const specifier = source.slice(at, at + m[2].length);
      if (!/^\.\.?(?:\/|$)/.test(specifier)) continue; // a package or a node: module
      const load = { line: lineOf(m.index), text: shown(m.index, m.index + m[0].length) };
      const wanted = posix.join(dir, specifier);
      const target = [wanted, `${wanted}.js`, `${wanted}.cjs`, `${wanted}.json`, `${wanted}/index.js`]
        .find(p => !p.startsWith('..') && exists(p) && fs.statSync(path.join(root, p)).isFile());
      loads.push(target ? { ...load, target } : { ...load, problem: `asks for ${wanted}, which is not a file of the repository` });
    }
  }
  for (const m of code.matchAll(CALLS)) {
    if (literalCalls.has(m.index)) continue;
    const end = code.indexOf('\n', m.index);
    loads.push({
      line: lineOf(m.index),
      text: shown(m.index, end === -1 ? code.length : end),
      problem: `calls ${m[1]}() with something other than one string, so what it loads cannot be read; write the path as a string`,
    });
  }

  // Directories the file names from its own place, then the paths built on them.
  const dirs = new Map([['__dirname', null]]);
  for (const m of code.matchAll(DIR_CONST)) dirs.set(m[1], dir);
  if (dirs.get('__dirname') === null) dirs.delete('__dirname');
  for (const pass of ['constants', 'loads']) {
    for (const m of code.matchAll(PATH_CALL)) {
      const base = /^[\w$]+$/.test(m[2]) ? dirs.get(m[2]) : dir;
      if (base === undefined) continue;
      const parts = [];
      let end = m.index + m[0].length;
      for (;;) {
        NEXT_STRING.lastIndex = end;
        const s = NEXT_STRING.exec(code);
        if (!s) break;
        end = NEXT_STRING.lastIndex;
        parts.push(source.slice(end - 1 - s[2].length, end - 1));
      }
      const complete = /^\s*\)/.test(code.slice(end));
      const target = posix.join(base, ...parts);
      if (target.startsWith('..')) continue; // outside the repository
      if (pass === 'constants') {
        if (m[1] && complete) dirs.set(m[1], target);
      } else if (parts.length && target !== '.' && !withParents(target).some(p => SKIP_NAMES.has(posix.basename(p))) && exists(target)) {
        loads.push({ line: lineOf(m.index), text: `${shown(m.index + m[0].indexOf('path'), end)}${complete ? ')' : ', ...)'}`, target });
      }
    }
  }
  return loads.sort((a, b) => a.line - b.line);
}

/**
 * Every load of the non-test modules under src/ and of the modules they
 * reach, that the image or the npm package does not satisfy. One line each:
 * `<file>:<line>: <the load> ...`.
 */
function missingLoads({ root, image, packed }) {
  const files = repoFiles(root);
  const imagePathOf = new Map([...image].map(([at, file]) => [file, at]));
  const imagePaths = [...image.keys()];
  const packedSet = new Set(packed);
  const queue = files.filter(f => f.startsWith('src/') && MODULE.test(f) && !TEST_FILE.test(f)).sort();
  const seen = new Set(queue);
  const findings = [];

  for (let file; (file = queue.shift());) {
    if (!fs.existsSync(path.join(root, file))) continue; // written and removed by another test meanwhile
    if (file.startsWith('src/') && !imagePathOf.has(file)) findings.push(`${file}: no COPY line of the Dockerfile puts this file in the image`);
    for (const load of loadsOf(root, file)) {
      const where = `${file}:${load.line}: ${load.text}`;
      if (load.problem) { findings.push(`${where} ${load.problem}`); continue; }
      const { target } = load;
      const isDir = fs.statSync(path.join(root, target)).isDirectory();

      // Where the loading file sits in the image decides where it looks. A
      // loading file that is not in the image was reported where it is loaded.
      const from = imagePathOf.get(file);
      if (from !== undefined) {
        const asked = posix.resolve(posix.dirname(from), posix.relative(posix.dirname(file), target));
        const held = isDir ? imagePaths.some(p => p.startsWith(`${asked}/`)) : image.get(asked) === target;
        if (!held) findings.push(`${where} loads ${target}, which no COPY line of the Dockerfile puts in the image at ${asked}`);
      }
      const shipped = isDir ? packed.some(p => p.startsWith(`${target}/`)) : packedSet.has(target);
      if (!shipped) findings.push(`${where} loads ${target}, which .npmignore leaves out of the npm package`);

      if (!isDir && MODULE.test(target) && !seen.has(target)) { seen.add(target); queue.push(target); }
    }
  }
  return findings;
}

/** The files of the npm package of the checkout at `root`, as `.npmignore` leaves them. */
function packedFiles(root) {
  const result = spawnSync(
    'npm',
    ['pack', '--dry-run', '--json', '--offline', '--ignore-scripts', '--no-update-notifier', '--logs-max=0'],
    { cwd: root, encoding: 'utf-8', shell: process.platform === 'win32' },
  );
  assert.equal(result.status, 0, `npm pack --dry-run failed: ${result.error ? result.error.message : result.stderr}`);
  return JSON.parse(result.stdout)[0].files.map(f => f.path);
}

// ---------------------------------------------------------------------------

const read = file => fs.readFileSync(path.join(REPO, file), 'utf-8');
const DOCKERFILE = read('Dockerfile');
const DOCKERIGNORE = read('.dockerignore');
// Listed before the pack and before any test writes a file into the checkout.
const FILES = repoFiles(REPO);
const PACKED = packedFiles(REPO);
const imageOf = dockerfile => imageFiles({ dockerfile, dockerignore: DOCKERIGNORE, files: FILES });

/** The Dockerfile without the COPY lines that name a path under scripts/. */
const withoutScripts = dockerfile => dockerfile.split('\n').filter(l => !/^\s*(?:COPY|ADD)\b.*\bscripts\//.test(l)).join('\n');

/** The line of `file` that holds `text`, read from the file so the test follows an edit. */
function lineWith(file, text) {
  const index = read(file).split('\n').findIndex(l => l.includes(text));
  assert.notEqual(index, -1, `${file} no longer holds ${text}`);
  return index + 1;
}

test('the image and the npm package hold every file the shipped code loads', () => {
  const findings = missingLoads({ root: REPO, image: imageOf(DOCKERFILE), packed: PACKED });
  assert.deepEqual(
    findings, [],
    `the shipped code loads ${findings.length} file(s) that the image or the npm package does not hold.\n`
    + 'Copy the file in the Dockerfile, or take its pattern out of .npmignore:\n'
    + findings.map(f => `  ${f}`).join('\n'),
  );
});

test('the COPY lines are read as docker reads them', () => {
  const image = imageOf(DOCKERFILE);
  assert.equal(image.get('/app/src/index.js'), 'src/index.js');
  assert.equal(image.get('/app/package.json'), 'package.json');
  assert.equal(image.get('/app/package-lock.json'), 'package-lock.json', 'a source with a wildcard');
  assert.equal(image.get('/app/public/index.html'), 'public/index.html');
  assert.equal(image.get('/app/README.md'), undefined, 'a file no COPY line names');
  assert.ok([...image.values()].every(f => !f.startsWith('test/') && !f.startsWith('.github/')), 'the image holds no test and no workflow');

  const madeUp = imageFiles({
    dockerfile: [
      'FROM scratch AS build', 'COPY . /build/',
      'FROM scratch', 'WORKDIR /srv', 'WORKDIR app',
      'COPY --chown=1:1 a/ lib/', 'COPY ["b/one.txt", "renamed.txt"]', 'COPY --from=build /build/x /x', 'COPY b/*.md \\', '  docs', 'COPY . ./all/',
    ].join('\n'),
    dockerignore: '# kept out\nsecret\n*.log\n!keep.log\n',
    files: ['a/x.js', 'a/deep/y.js', 'b/one.txt', 'b/two.md', 'secret/key', 'run.log', 'keep.log', 'b/inner.log'],
  });
  assert.deepEqual(Object.fromEntries(madeUp), {
    '/srv/app/lib/x.js': 'a/x.js',
    '/srv/app/lib/deep/y.js': 'a/deep/y.js',
    '/srv/app/renamed.txt': 'b/one.txt',
    '/srv/app/docs/two.md': 'b/two.md',
    '/srv/app/all/a/x.js': 'a/x.js',
    '/srv/app/all/a/deep/y.js': 'a/deep/y.js',
    '/srv/app/all/b/one.txt': 'b/one.txt',
    '/srv/app/all/b/two.md': 'b/two.md',
    '/srv/app/all/keep.log': 'keep.log',
    '/srv/app/all/b/inner.log': 'b/inner.log',
  });
});

test('a Dockerfile that copies nothing from scripts/ fails with the file and line of each load', () => {
  const findings = missingLoads({ root: REPO, image: imageOf(withoutScripts(DOCKERFILE)), packed: PACKED });
  const browse = lineWith('src/browse.js', "import('../scripts/aim-claims.mjs')");
  assert.deepEqual(findings, [
    `src/browse.js:${browse}: import('../scripts/aim-claims.mjs') loads scripts/aim-claims.mjs, `
    + 'which no COPY line of the Dockerfile puts in the image at /app/scripts/aim-claims.mjs',
  ]);
});

test('a made-up COPY list that leaves out one file is reported', () => {
  // Three of the four files of `dvaa selftest --claims`: the request set is left out.
  const planted = `${withoutScripts(DOCKERFILE)}\nCOPY scripts/aim-claims.mjs scripts/aim-claims.json scripts/aim-arms.mjs ./scripts/\n`;
  const line = lineWith('scripts/aim-arms.mjs', "'aim-arms.requests.json'");
  assert.deepEqual(missingLoads({ root: REPO, image: imageOf(planted), packed: PACKED }), [
    `scripts/aim-arms.mjs:${line}: path.join(REPO, 'scripts', 'aim-arms.requests.json') loads scripts/aim-arms.requests.json, `
    + 'which no COPY line of the Dockerfile puts in the image at /app/scripts/aim-arms.requests.json',
  ]);

  // The whole folder, copied to a place the code does not ask for.
  const moved = `${withoutScripts(DOCKERFILE)}\nCOPY scripts/ ./tools/\n`;
  const browse = lineWith('src/browse.js', "import('../scripts/aim-claims.mjs')");
  const findings = missingLoads({ root: REPO, image: imageOf(moved), packed: PACKED });
  assert.ok(
    findings.some(f => f.startsWith(`src/browse.js:${browse}: `) && f.endsWith('in the image at /app/scripts/aim-claims.mjs')),
    `a file copied to another path is not at the path the code asks for:\n${findings.join('\n')}`,
  );
});

test('a made-up .npmignore that leaves out one file is reported', () => {
  const root = path.join(scratch, 'npmignore');
  for (const entry of ['src', 'scripts', 'public', 'scenarios', 'package.json']) fs.cpSync(path.join(REPO, entry), path.join(root, entry), { recursive: true });
  fs.writeFileSync(path.join(root, '.npmignore'), `${read('.npmignore')}\nscripts/aim-claims.json\n`);
  const line = lineWith('scripts/aim-claims.mjs', "'aim-claims.json'");
  assert.deepEqual(missingLoads({ root, image: imageOf(DOCKERFILE), packed: packedFiles(root) }), [
    `scripts/aim-claims.mjs:${line}: path.join(REPO, 'scripts', 'aim-claims.json') loads scripts/aim-claims.json, `
    + 'which .npmignore leaves out of the npm package',
  ]);
});

test('every kind of load is found in a made-up tree, and text that is not code is not', () => {
  const root = path.join(scratch, 'made-up');
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  write('src/main.js', [
    "import fs from 'node:fs';",                                  // 1: not a path
    "import { a,",                                                // 2: a statement over two lines
    "  b } from '../lib/static.js';",
    "export { c } from '../lib/exported.js';",                    // 4
    "import '../lib/effect.js';",                                 // 5
    "import './inside.js';",                                      // 6: inside src/
    "// import '../lib/in-a-comment.js';",
    "/* require('../lib/in-a-block-comment.js') */",
    "const text = 'import x from \"../lib/in-a-string.js\"';",
    "const page = `",
    "import y from '../lib/in-a-template.js';",
    "${await import('../lib/in-a-template-expression.js')}`;",    // 12: code inside a template
    "const pattern = /import\\('..\\/lib\\/in-a-regex.js'\\)/;",
    "const lazy = () => import('../lib/dynamic.js');",            // 14
    "const old = require('../lib/required');",                    // 15: no extension
    "const where = new URL('../lib/by-url.txt', import.meta.url);", // 16
    "const __dirname = path.dirname(fileURLToPath(import.meta.url));",
    "const ROOT = path.resolve(__dirname, '..');",
    "const data = path.join(ROOT, 'lib', 'data.json');",          // 19
    "const made = path.join(ROOT, 'written-at-run-time.json');",  // not in the repository
    "const dir = path.join(ROOT, 'assets', name);",               // 21: a directory, then a variable
    "loader.import('../lib/a-method.js');",
    "const any = await import(name);",                            // 23: cannot be read
    "import gone from '../lib/gone.js';",                         // 24: not a file
  ].join('\n'));
  write('src/inside.js', '');
  write('src/main.test.js', "import '../test-only/helper.js';\n");
  write('lib/static.js', "import './second.js';\n");
  write('lib/second.js', "const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');\nread(path.join(HERE, 'lib', 'second.json'));\n");
  for (const file of ['exported.js', 'effect.js', 'in-a-template-expression.js', 'dynamic.js', 'required.js', 'by-url.txt', 'data.json', 'second.json']) write(`lib/${file}`, '');
  write('assets/logo.txt', '');

  const files = repoFiles(root);
  const everything = imageFiles({ dockerfile: 'FROM scratch\nWORKDIR /app\nCOPY src/ ./src/\nCOPY lib/ ./lib/\nCOPY assets/ ./assets/\n', files });
  const unreadable = [
    'src/main.js:23: import(name); calls import() with something other than one string, so what it loads cannot be read; write the path as a string',
    "src/main.js:24: import gone from '../lib/gone.js' asks for lib/gone.js, which is not a file of the repository",
  ];
  assert.deepEqual(missingLoads({ root, image: everything, packed: files }), unreadable, 'with every file copied and packed');

  const onlySrc = imageFiles({ dockerfile: 'FROM scratch\nWORKDIR /app\nCOPY src/ ./src/\n', files });
  const missing = (line, text, target) => `src/main.js:${line}: ${text} loads ${target}, which no COPY line of the Dockerfile puts in the image at /app/${target}`;
  assert.deepEqual(missingLoads({ root, image: onlySrc, packed: files }), [
    missing(2, "import { a, b } from '../lib/static.js'", 'lib/static.js'),
    missing(4, "export { c } from '../lib/exported.js'", 'lib/exported.js'),
    missing(5, "import '../lib/effect.js'", 'lib/effect.js'),
    missing(12, "import('../lib/in-a-template-expression.js')", 'lib/in-a-template-expression.js'),
    missing(14, "import('../lib/dynamic.js')", 'lib/dynamic.js'),
    missing(15, "require('../lib/required')", 'lib/required.js'),
    missing(16, "new URL('../lib/by-url.txt', import.meta.url)", 'lib/by-url.txt'),
    missing(19, "path.join(ROOT, 'lib', 'data.json')", 'lib/data.json'),
    missing(21, "path.join(ROOT, 'assets', ...)", 'assets'),
    ...unreadable,
  ], 'a file that is not in the image is reported once, where it is loaded, and not again for each file it loads');

  // lib/static.js is read too, and so is what it loads in turn.
  const withoutOneFile = imageFiles({ dockerfile: 'FROM scratch\nWORKDIR /app\nCOPY src/ ./src/\nCOPY lib/*.js lib/*.txt lib/data.json ./lib/\nCOPY assets/ ./assets/\n', files });
  assert.deepEqual(missingLoads({ root, image: withoutOneFile, packed: files }), [
    ...unreadable,
    "lib/second.js:2: path.join(HERE, 'lib', 'second.json') loads lib/second.json, which no COPY line of the Dockerfile puts in the image at /app/lib/second.json",
  ]);

  const noEntry = imageFiles({ dockerfile: 'FROM scratch\nWORKDIR /app\nCOPY src/inside.js ./src/\nCOPY lib/ ./lib/\nCOPY assets/ ./assets/\n', files });
  assert.deepEqual(missingLoads({ root, image: noEntry, packed: files }), [
    'src/main.js: no COPY line of the Dockerfile puts this file in the image',
    ...unreadable,
  ]);

  const packedWithoutData = files.filter(f => f !== 'lib/second.json' && !f.startsWith('assets/'));
  assert.deepEqual(missingLoads({ root, image: everything, packed: packedWithoutData }), [
    "src/main.js:21: path.join(ROOT, 'assets', ...) loads assets, which .npmignore leaves out of the npm package",
    ...unreadable,
    "lib/second.js:2: path.join(HERE, 'lib', 'second.json') loads lib/second.json, which .npmignore leaves out of the npm package",
  ]);
});

// ---------------------------------------------------------------------------
// The command, run in a directory laid out as the image is.

/** Put the files of the COPY lines under `name`, with the installed packages beside them as `npm install` leaves them. */
function layOut(name, dockerfile) {
  const top = path.join(scratch, name);
  for (const [at, file] of imageOf(dockerfile)) {
    // A file another test wrote into the checkout and has removed since is not a file of the image.
    if (fs.existsSync(path.join(REPO, file))) fs.cpSync(path.join(REPO, file), path.join(top, at), { recursive: true });
  }
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(top, 'app', 'node_modules'), 'junction');
  return path.join(top, 'app');
}

function runClaims(app) {
  return spawnSync(process.execPath, ['src/index.js', 'selftest', '--claims'], {
    cwd: app,
    env: { PATH: process.env.PATH, HOME: path.dirname(app), TMPDIR: os.tmpdir(), XDG_CONFIG_HOME: path.join(path.dirname(app), 'config') },
    encoding: 'utf-8',
    timeout: 60_000,
  });
}

test('`dvaa selftest --claims` runs on the files the Dockerfile copies', () => {
  const app = layOut('image', DOCKERFILE);
  assert.deepEqual(fs.readdirSync(path.join(app, 'scripts')).sort(), [
    'aim-arms.mjs', 'aim-arms.requests.json', 'aim-claims.json', 'aim-claims.mjs',
  ], 'the image holds the files the command loads and none of the build and test tools beside them');
  const run = runClaims(app);
  assert.equal(run.status, 0, `exit ${run.status}\n${run.stdout}\n${run.stderr}`);
  const record = JSON.parse(fs.readFileSync(path.join(app, 'aim-claims-record.json'), 'utf-8'));
  assert.deepEqual(record.problems, []);
  assert.ok(record.claims.length > 0, 'the record holds the claims');
});

test('`dvaa selftest --claims` cannot run when the Dockerfile copies nothing from scripts/', () => {
  const run = runClaims(layOut('image-without-scripts', withoutScripts(DOCKERFILE)));
  assert.notEqual(run.status, 0, 'the command ran without the files it loads');
  assert.match(run.stderr, /Cannot find module '[^']*\/app\/scripts\/aim-claims\.mjs' imported from \S*\/app\/src\/browse\.js/);
});
