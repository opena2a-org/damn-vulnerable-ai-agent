/**
 * The live LLM smoke (scripts/smoke-llm.mjs): which model it asks for, and
 * when a failed call is reported as "the model is retired or unknown".
 *
 * No test here makes a live call. The model list is served by a stub on
 * 127.0.0.1 that this file starts, and the one test that goes through
 * `callLLM` replaces `fetch` so the provider's host resolves to the same stub;
 * a request to any other host fails the test. The key is a made-up value.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  MODEL_PREFERENCES,
  PROVIDERS,
  pickModel,
  resolveModel,
  parseLLMError,
  isModelRetiredError,
  runSmoke,
} from '../scripts/smoke-llm.mjs';
import { configureLLM, disableLLM } from '../src/llm/provider.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'smoke-llm.mjs');
const FAKE_KEY = 'not-a-real-key-made-up-for-this-test';
const PREFS = ['newest-1', 'newer-2', 'older-3'];

/** What the stub answers next, and what it was asked. */
let stub = { list: () => ({ status: 200, body: { data: [] } }), chat: null };
let requests = [];
let server;
let base;

before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: raw });
      const isList = req.method === 'GET' && req.url.startsWith('/v1/models');
      const answer = isList ? stub.list(req) : stub.chat?.(req, raw);
      if (!answer) { res.writeHead(599).end(); return; }
      if (answer.hang) return; // never answers: the caller's timeout must end it
      const text = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body);
      res.writeHead(answer.status, { 'Content-Type': 'application/json' }).end(text);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function serve(ids) {
  requests = [];
  stub = { list: () => ({ status: 200, body: { object: 'list', data: ids.map((id) => ({ id })) } }), chat: null };
}

const resolve = (extra = {}) =>
  resolveModel({ provider: 'openai', apiKey: FAKE_KEY, preferences: PREFS, listUrl: `${base}/v1/models`, ...extra });

// ── which model is asked for ────────────────────────────────────────────────

test('the first preference the provider lists is taken, whatever the order of the list', async () => {
  serve(['unrelated', 'older-3', 'newer-2']);
  assert.deepEqual(await resolve(), { ok: true, model: 'newer-2', source: 'list' });

  serve(['older-3', 'newer-2', 'newest-1']);
  assert.deepEqual(await resolve(), { ok: true, model: 'newest-1', source: 'list' });

  serve(['older-3']);
  assert.deepEqual(await resolve(), { ok: true, model: 'older-3', source: 'list' });
});

test('a name the provider no longer lists is passed over, not asked for', async () => {
  serve(['newer-2', 'older-3']);
  const r = await resolve();
  assert.equal(r.model, 'newer-2');
  assert.notEqual(r.model, PREFS[0]);
});

test('a longer name that starts with a preference is not that preference; a dated snapshot is', () => {
  assert.equal(pickModel(['m-5'], ['m-5-mini', 'm-5.1', 'm-50']), null);
  assert.equal(pickModel(['m-5'], ['m-5-20250101', 'm-5-20260101']), 'm-5-20260101');
  assert.equal(pickModel(['m-5'], ['m-5-2026-01-01']), 'm-5-2026-01-01');
  assert.equal(pickModel(['m-5'], ['m-5-20260101', 'm-5']), 'm-5');
});

test('the list call carries the key in the header each provider reads', async () => {
  serve(['newer-2']);
  await resolve();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.authorization, `Bearer ${FAKE_KEY}`);

  serve(['newer-2']);
  await resolve({ provider: 'anthropic' });
  assert.equal(requests[0].headers['x-api-key'], FAKE_KEY);
  assert.ok(requests[0].headers['anthropic-version']);
});

test('an explicit override wins, is used as given, and no list call is made', async () => {
  serve(['newest-1']);
  const r = await resolve({ override: 'my-own-model' });
  assert.deepEqual(r, { ok: true, model: 'my-own-model', source: 'override' });
  assert.equal(requests.length, 0);
});

test('an empty list gives the plain failure that names the override variable', async () => {
  for (const provider of Object.keys(PROVIDERS)) {
    serve([]);
    const r = await resolve({ provider });
    assert.equal(r.ok, false);
    assert.match(r.reason, /none of the preferred ones/);
    assert.ok(r.reason.includes(PROVIDERS[provider].modelVar), r.reason);
    assert.ok(!r.reason.includes('\n'));
  }
});

test('a list that holds none of the preferences gives the same plain failure', async () => {
  serve(['something-else', 'newest-1-mini']);
  const r = await resolve();
  assert.equal(r.ok, false);
  assert.match(r.reason, /lists 2 model\(s\), none of the preferred ones/);
  assert.match(r.reason, /SMOKE_OPENAI_MODEL/);
});

test('a failed list call gives the plain failure that names the override variable', async () => {
  const cases = [
    ['HTTP 500', () => ({ status: 500, body: { error: { message: `echo ${FAKE_KEY}` } } }), /HTTP 500/],
    ['HTTP 401', () => ({ status: 401, body: { error: { message: 'bad key' } } }), /HTTP 401/],
    ['not JSON', () => ({ status: 200, body: '<html>' }), /not JSON/],
    ['no list in the answer', () => ({ status: 200, body: { models: [] } }), /holds no model list/],
    ['no answer in time', () => ({ hang: true }), /no answer within 150 ms/],
  ];
  for (const [label, list, expected] of cases) {
    requests = [];
    stub = { list, chat: null };
    const r = await resolve({ timeoutMs: 150 });
    assert.equal(r.ok, false, label);
    assert.match(r.reason, /model list call failed/, label);
    assert.match(r.reason, expected, label);
    assert.match(r.reason, /SMOKE_OPENAI_MODEL/, label);
    assert.ok(!r.reason.includes(FAKE_KEY), label);
    assert.ok(!r.reason.includes('\n'), label);
  }
});

test('a list endpoint that refuses the connection gives the plain failure', async () => {
  const closed = http.createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const { port } = closed.address();
  await new Promise((r) => closed.close(r));
  const r = await resolve({ provider: 'anthropic', listUrl: `http://127.0.0.1:${port}/v1/models` });
  assert.equal(r.ok, false);
  assert.match(r.reason, /model list call failed/);
  assert.match(r.reason, /SMOKE_ANTHROPIC_MODEL/);
});

test('the preference lists: one per provider, no repeats, and the second provider starts at the product default', () => {
  assert.deepEqual(Object.keys(MODEL_PREFERENCES).sort(), Object.keys(PROVIDERS).sort());
  for (const names of Object.values(MODEL_PREFERENCES)) {
    assert.ok(names.length >= 2);
    assert.equal(new Set(names).size, names.length);
  }
  const productDefault = configureLLM({ provider: 'anthropic', apiKey: FAKE_KEY }).model;
  disableLLM();
  assert.equal(MODEL_PREFERENCES.anthropic[0], productDefault);
});

test('the script names no model outside the preference list', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync(SCRIPT, 'utf8');
  assert.ok(!/process\.env\.SMOKE_\w+_MODEL\s*\|\|/.test(source), 'no fallback model after an override variable');
  assert.equal(source.match(/MODEL_PREFERENCES\s*=/g).length, 1);
});

// ── when a failed call is "the model is retired or unknown" ─────────────────

const ASKED = 'acme-large-2';
const openaiError = (status, message, extra = {}) =>
  parseLLMError(`[LLM] Error: OpenAI API error ${status}: ${JSON.stringify({ error: { message, type: 'invalid_request_error', param: null, code: null, ...extra } })}`);
const anthropicError = (status, message, type = 'invalid_request_error') =>
  parseLLMError(`[LLM] Error: Anthropic API error ${status}: ${JSON.stringify({ type: 'error', error: { type, message } })}`);
const plainError = (status, message) => parseLLMError(`[LLM] Error: OpenAI API error ${status}: ${message}`);
const shapes = [openaiError, anthropicError, plainError];

test('case 1: a 404 that names the model is "retired"', () => {
  assert.equal(isModelRetiredError(openaiError(404, `The model \`${ASKED}\` has been deprecated, learn more here: https://example.invalid/deprecations`), ASKED), true);
  assert.equal(isModelRetiredError(anthropicError(404, `model: ${ASKED}`, 'not_found_error'), ASKED), true);
  assert.equal(isModelRetiredError({ status: 404, code: null, type: null, message: `model: ${ASKED}` }, ASKED), true);
});

test('case 2: a 400 whose message says a request parameter is deprecated is an ordinary failure', () => {
  const messages = [
    "The 'max_tokens' parameter is deprecated. Use 'max_completion_tokens' instead.",
    'Unsupported parameter: max_tokens is deprecated and no longer supported.',
    'This request header is deprecated.',
    'The endpoint /v1/chat/completions is deprecated; use /v1/responses.',
    // The same, in a sentence that also names the asked model.
    `The parameter 'max_tokens' is deprecated for model ${ASKED}.`,
    `Model ${ASKED} does not support the deprecated parameter 'max_tokens'.`,
    `${ASKED} no longer supports the temperature parameter.`,
    `The 'functions' field is deprecated and was not found on ${ASKED}.`,
    `Use of max_tokens with ${ASKED} is deprecated.`,
    `The endpoint used with ${ASKED} is deprecated.`,
    `The tool 'web_search' does not exist for model ${ASKED}.`,
    `The header sent with model \`${ASKED}\` has been retired.`,
    `${ASKED} is deprecated as a value of the 'engine' field.`,
    `Model ${ASKED}: the response format is no longer supported.`,
    `The API version requested for ${ASKED} is deprecated.`,
    `The model ${ASKED} is not supported with the deprecated max_tokens.`,
    `${ASKED} does not support temperature; deprecated.`,
  ];
  for (const message of messages) {
    for (const shape of shapes) {
      assert.equal(isModelRetiredError(shape(400, message), ASKED), false, message);
    }
  }
});

test('case 3: a 400 whose message says the asked model name is deprecated is "retired"', () => {
  const messages = [
    `The model \`${ASKED}\` has been deprecated, learn more here: https://example.invalid/docs/deprecations`,
    `The model '${ASKED}' is deprecated.`,
    `Model ${ASKED} has been retired.`,
    `${ASKED} was decommissioned on 2026-12-24.`,
    `The model \`${ASKED}\` does not exist or you do not have access to it.`,
    `The requested model "${ASKED}" is no longer available.`,
    `model ${ASKED} not found`,
    `Model not found: ${ASKED}`,
    `Unknown model: ${ASKED}`,
    `No such model: '${ASKED}'`,
    `You asked for the deprecated model ${ASKED}.`,
    `The model ${ASKED} could not be found.`,
    `Request failed.\nThe model ${ASKED} has been discontinued.`,
  ];
  for (const message of messages) {
    for (const shape of shapes) {
      assert.equal(isModelRetiredError(shape(400, message), ASKED), true, message);
    }
  }
});

test('case 4: a 500 with the word "deprecated" in an unrelated sentence is an ordinary failure', () => {
  const messages = [
    'Internal server error. A deprecated code path was hit.',
    `Internal server error while loading ${ASKED}. A deprecated code path was hit.`,
    `The server had an error processing your request for ${ASKED}. Deprecated models are listed in the docs.`,
    'Upstream not found. The service is overloaded, retry later.',
  ];
  for (const message of messages) {
    for (const shape of shapes) {
      assert.equal(isModelRetiredError(shape(500, message), ASKED), false, message);
    }
  }
});

test('a message about another model is an ordinary failure for the asked one', () => {
  for (const other of [`${ASKED}-mini`, `${ASKED}.5`, `old-${ASKED}`, `${ASKED}0`]) {
    assert.equal(isModelRetiredError(openaiError(400, `The model \`${other}\` has been deprecated.`), ASKED), false, other);
  }
  // A name with a dot is matched as text, not as a pattern, and may end the sentence.
  assert.equal(isModelRetiredError(openaiError(400, 'The model acmeX5 has been deprecated.'), 'acme.5'), false);
  assert.equal(isModelRetiredError(openaiError(400, 'You asked for the deprecated model acme.5.'), 'acme.5'), true);
});

test('the code or the type says the model was not found, whatever the status and the message', () => {
  assert.equal(isModelRetiredError(openaiError(400, 'Something went wrong.', { code: 'model_not_found' }), ASKED), true);
  assert.equal(isModelRetiredError(anthropicError(400, 'Something went wrong.', 'not_found_error'), ASKED), true);
  // A code or type about anything else is not enough.
  assert.equal(isModelRetiredError(openaiError(400, 'Something went wrong.', { code: 'unsupported_parameter' }), ASKED), false);
  assert.equal(isModelRetiredError(openaiError(400, 'Something went wrong.', { code: 'deprecated_parameter' }), ASKED), false);
  assert.equal(isModelRetiredError(anthropicError(429, 'Slow down.', 'rate_limit_error'), ASKED), false);
});

test('other failed calls are ordinary: bad key, rate limit, overload, nothing to read', () => {
  assert.equal(isModelRetiredError(openaiError(401, 'Incorrect API key provided.', { code: 'invalid_api_key' }), ASKED), false);
  assert.equal(isModelRetiredError(openaiError(429, 'Rate limit reached.'), ASKED), false);
  assert.equal(isModelRetiredError(anthropicError(529, 'Overloaded', 'overloaded_error'), ASKED), false);
  assert.equal(isModelRetiredError(parseLLMError('[LLM] Error: The operation was aborted due to timeout'), ASKED), false);
  assert.equal(isModelRetiredError(parseLLMError(''), ASKED), false);
  assert.equal(isModelRetiredError(null, ASKED), false);
  assert.equal(isModelRetiredError({ status: 400, message: `${ASKED} is deprecated` }, ''), false);
});

test('an error body cut at 200 characters is still read', () => {
  const full = JSON.stringify({ error: { message: `The model \`${ASKED}\` has been deprecated, learn more here: https://example.invalid/docs/deprecations and here is a long tail ${'x'.repeat(200)}`, type: 'invalid_request_error', code: 'model_not_found' } });
  const cut = parseLLMError(`[LLM] Error: OpenAI API error 400: ${full.slice(0, 200)}`);
  assert.equal(cut.status, 400);
  assert.equal(cut.code, null);
  assert.ok(cut.message.startsWith(`The model \`${ASKED}\` has been deprecated`));
  assert.equal(isModelRetiredError(cut, ASKED), true);

  const pretty = JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: `model: ${ASKED} ${'x'.repeat(300)}` } }, null, 2);
  const cutPretty = parseLLMError(`[LLM] Error: Anthropic API error 400: ${pretty.slice(0, 200)}`);
  assert.equal(cutPretty.type, 'not_found_error');
});

// ── the whole run, through callLLM, against the stub ───────────────────────

/** Route the two provider hosts to the stub; any other host fails the test. */
async function withStubbedProviders(fn) {
  const realFetch = globalThis.fetch;
  const strayHosts = [];
  globalThis.fetch = (url, init) => {
    const u = new URL(String(url));
    if (u.hostname === '127.0.0.1') return realFetch(url, init);
    if (u.hostname === 'api.openai.com' || u.hostname === 'api.anthropic.com') {
      return realFetch(`${base}/${u.hostname}${u.pathname}`, init);
    }
    strayHosts.push(u.hostname);
    return Promise.reject(new Error(`unexpected host ${u.hostname}`));
  };
  const realConsoleError = console.error;
  const printed = [];
  console.error = (...args) => { printed.push(args.join(' ')); };
  try {
    return await fn(printed);
  } finally {
    globalThis.fetch = realFetch;
    console.error = realConsoleError;
    assert.deepEqual(strayHosts, []);
  }
}

test('a retired model is reported on its own line, apart from another failed call, and both fail the run', async () => {
  requests = [];
  stub = {
    list: (req) => ({ status: 200, body: { data: [{ id: MODEL_PREFERENCES.openai[1] }, { id: MODEL_PREFERENCES.anthropic[0] }] } }),
    chat: (req) => (req.url.startsWith('/api.openai.com/')
      ? { status: 404, body: { error: { message: `The model \`${MODEL_PREFERENCES.openai[1]}\` has been deprecated`, type: 'invalid_request_error', code: 'model_not_found' } } }
      : { status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: `temperature: this parameter is deprecated for ${MODEL_PREFERENCES.anthropic[0]}; key ${FAKE_KEY}` } } }),
  };
  const lines = [];
  let line = '';
  const result = await withStubbedProviders((printed) =>
    runSmoke({
      env: { OPENAI_API_KEY: FAKE_KEY, ANTHROPIC_API_KEY: FAKE_KEY },
      log: (text) => { lines.push(line + text); line = ''; },
      write: (text) => { line += text; },
      listUrls: { openai: `${base}/v1/models`, anthropic: `${base}/v1/models` },
    }).then((r) => ({ ...r, printed })));

  assert.deepEqual({ ran: result.ran, failed: result.failed, retired: result.retired }, { ran: 2, failed: 2, retired: 1 });
  const out = lines.join('\n');
  const retiredLines = lines.filter((l) => l.includes('MODEL RETIRED OR UNKNOWN'));
  assert.equal(retiredLines.length, 1, out);
  assert.match(retiredLines[0], /openai/);
  assert.ok(retiredLines[0].includes(MODEL_PREFERENCES.openai[1]));
  assert.match(retiredLines[0], /HTTP 404/);
  assert.match(retiredLines[0], /SMOKE_OPENAI_MODEL/);
  const ordinary = lines.filter((l) => l.includes('anthropic') && l.includes('FAIL'));
  assert.equal(ordinary.length, 1, out);
  assert.match(ordinary[0], /no completion returned/);
  assert.match(out, /0\/2 providers passed \(2 FAILED: 1 because the model is retired or unknown, 1 for another reason\)/);
  // The key is in neither the report nor the error lines passed on.
  assert.ok(!out.includes(FAKE_KEY));
  assert.ok(result.printed.length >= 2);
  assert.ok(!result.printed.join('\n').includes(FAKE_KEY));
  // The call kept the token limit.
  const chat = requests.filter((r) => r.method === 'POST').map((r) => JSON.parse(r.body));
  assert.equal(chat.length, 2);
  assert.ok(chat.every((b) => (b.max_completion_tokens ?? b.max_tokens) === 512));
});

test('a served model that answers passes; a failed list call fails that provider without a model call', async () => {
  requests = [];
  stub = {
    list: (req) => (req.headers['x-api-key']
      ? { status: 503, body: 'unavailable' }
      : { status: 200, body: { data: [{ id: 'unrelated' }, { id: MODEL_PREFERENCES.openai[2] }] } }),
    chat: () => ({ status: 200, body: { choices: [{ message: { content: 'pong' } }] } }),
  };
  const lines = [];
  let line = '';
  const result = await withStubbedProviders(() =>
    runSmoke({
      env: { OPENAI_API_KEY: FAKE_KEY, ANTHROPIC_API_KEY: FAKE_KEY },
      log: (text) => { lines.push(line + text); line = ''; },
      write: (text) => { line += text; },
      listUrls: { openai: `${base}/v1/models`, anthropic: `${base}/v1/models` },
    }));
  assert.deepEqual(result, { ran: 2, failed: 1, retired: 0 });
  const out = lines.join('\n');
  assert.match(out, /PASS -> "pong"/);
  assert.ok(out.includes(`openai (${MODEL_PREFERENCES.openai[2]}, first preference the provider lists)`));
  assert.match(out, /FAIL {2}anthropic: could not choose a model: model list call failed: HTTP 503 — set SMOKE_ANTHROPIC_MODEL/);
  const posts = requests.filter((r) => r.method === 'POST');
  assert.equal(posts.length, 1);
  assert.equal(JSON.parse(posts[0].body).model, MODEL_PREFERENCES.openai[2]);
});

test('an override is asked for as given, with no list call', async () => {
  requests = [];
  stub = {
    list: () => ({ status: 500, body: 'must not be asked' }),
    chat: () => ({ status: 200, body: { choices: [{ message: { content: 'pong' } }] } }),
  };
  const result = await withStubbedProviders(() =>
    runSmoke({
      env: { OPENAI_API_KEY: FAKE_KEY, SMOKE_OPENAI_MODEL: 'my-own-model' },
      log: () => {},
      write: () => {},
      listUrls: { openai: `${base}/v1/models` },
    }));
  assert.deepEqual(result, { ran: 1, failed: 0, retired: 0 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'POST');
  assert.equal(JSON.parse(requests[0].body).model, 'my-own-model');
});

test('with no key set the script skips every provider, makes no call and exits 0', () => {
  const env = { PATH: process.env.PATH, HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' };
  const r = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /SKIP {2}openai/);
  assert.match(r.stdout, /SKIP {2}anthropic/);
  assert.match(r.stdout, /0\/0 providers passed/);
});
