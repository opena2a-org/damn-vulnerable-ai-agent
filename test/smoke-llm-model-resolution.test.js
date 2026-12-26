/**
 * The live LLM smoke (scripts/smoke-llm.mjs): which model it asks for, what it
 * does when the provider gives it no model list, and when a failed call is
 * reported as "the model is retired or unknown".
 *
 * No test here makes a live call. The model list is served by a stub on
 * 127.0.0.1 that this file starts, and the tests that go through `callLLM`
 * replace `fetch` so the provider's host resolves to the same stub; a request
 * to any other host fails the test. The key is a made-up value.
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
  redact,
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

test('a list call that gives no list hands back the preferences to be asked in order, with one line that says what it answered', async () => {
  const cases = [
    ['HTTP 403', () => ({ status: 403, body: { error: { message: `key ${FAKE_KEY} may not read models` } } }), /HTTP 403/],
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
    assert.deepEqual({ ok: r.ok, source: r.source, candidates: r.candidates }, { ok: true, source: 'walk', candidates: PREFS }, label);
    assert.equal(r.model, undefined, label);
    assert.match(r.listFailure, /model list call failed/, label);
    assert.match(r.listFailure, expected, label);
    assert.ok(!r.listFailure.includes(FAKE_KEY), label);
    assert.ok(!r.listFailure.includes('\n'), label);
    // Choosing made the list call and nothing else.
    assert.deepEqual(requests.map((q) => q.method), ['GET'], label);
  }
});

test('a list endpoint that refuses the connection hands back the preferences the same way', async () => {
  const closed = http.createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const { port } = closed.address();
  await new Promise((r) => closed.close(r));
  const r = await resolve({ provider: 'anthropic', listUrl: `http://127.0.0.1:${port}/v1/models` });
  assert.equal(r.ok, true);
  assert.equal(r.source, 'walk');
  assert.deepEqual(r.candidates, PREFS);
  assert.match(r.listFailure, /model list call failed/);
});

test('no list and no preference to ask is the plain failure that names the override variable', async () => {
  requests = [];
  stub = { list: () => ({ status: 403, body: 'no' }), chat: null };
  const r = await resolve({ preferences: [] });
  assert.equal(r.ok, false);
  assert.match(r.reason, /HTTP 403/);
  assert.match(r.reason, /SMOKE_OPENAI_MODEL/);
});

test('the key is struck out of a text, also when the text ends in a cut-off head of it', () => {
  assert.equal(redact(`a ${FAKE_KEY} b ${FAKE_KEY}`, FAKE_KEY), 'a [key redacted] b [key redacted]');
  assert.equal(redact(`Incorrect key: ${FAKE_KEY.slice(0, 9)}`, FAKE_KEY), 'Incorrect key: [key redacted]');
  assert.equal(redact('nothing of it here', FAKE_KEY), 'nothing of it here');
  assert.equal(redact('no key given', undefined), 'no key given');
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

/** One whole run against the stub. Every printed line is kept, and none may hold the key. */
async function smoke(env, { providers = ['openai'], listTimeoutMs } = {}) {
  requests = [];
  const lines = [];
  let line = '';
  const listUrls = Object.fromEntries(providers.map((p) => [p, `${base}/v1/models`]));
  const { result, printed } = await withStubbedProviders((captured) =>
    runSmoke({
      env,
      log: (text) => { lines.push(line + text); line = ''; },
      write: (text) => { line += text; },
      listUrls,
      listTimeoutMs,
    }).then((r) => ({ result: r, printed: captured })));
  const out = lines.join('\n');
  assert.equal(line, '', 'no line is left unfinished');
  assert.ok(!out.includes(FAKE_KEY), out);
  assert.ok(!printed.join('\n').includes(FAKE_KEY), printed.join('\n'));
  const chat = requests.filter((r) => r.method === 'POST');
  return {
    result,
    lines,
    out,
    printed,
    chat,
    asked: chat.map((r) => JSON.parse(r.body).model),
    listCalls: requests.filter((r) => r.method === 'GET').length,
  };
}

const OPENAI = MODEL_PREFERENCES.openai;
const ANTHROPIC = MODEL_PREFERENCES.anthropic;
const openaiPong = { status: 200, body: { choices: [{ message: { content: 'pong' } }] } };
const anthropicPong = { status: 200, body: { content: [{ type: 'text', text: 'pong' }] } };
const listRefused = () => ({ status: 403, body: { error: { message: `The key ${FAKE_KEY} has insufficient permissions: api.model.read`, type: 'invalid_request_error' } } });
const modelNotFound = (model) => ({
  status: 404,
  body: { error: { message: `The model \`${model}\` does not exist or you do not have access to it.`, type: 'invalid_request_error', param: null, code: 'model_not_found' } },
});
/** Answers each chat call by the model it asks for; a name not in the table is "model not found". */
const chatByModel = (table) => (req, raw) => {
  const { model } = JSON.parse(raw);
  const answer = table[model];
  return typeof answer === 'function' ? answer(model) : answer ?? modelNotFound(model);
};

test('the list succeeds: the first preference the provider lists is asked, there is no walk, and the lines are as before', async () => {
  stub = {
    list: (req) => ({ status: 200, body: { data: [{ id: 'unrelated' }, { id: OPENAI[2] }, { id: ANTHROPIC[1] }] } }),
    chat: (req) => (req.url.startsWith('/api.openai.com/') ? openaiPong : anthropicPong),
  };
  const run = await smoke({ OPENAI_API_KEY: FAKE_KEY, ANTHROPIC_API_KEY: FAKE_KEY }, { providers: ['openai', 'anthropic'] });
  assert.deepEqual(run.result, { ran: 2, failed: 0, retired: 0 });
  assert.deepEqual(run.lines, [
    'Live LLM smoke\n==============\n',
    `  ....  openai (${OPENAI[2]}, first preference the provider lists) ... PASS -> "pong"`,
    `  ....  anthropic (${ANTHROPIC[1]}, first preference the provider lists) ... PASS -> "pong"`,
    '\nResults: 2/2 providers passed',
  ]);
  assert.deepEqual(run.asked, [OPENAI[2], ANTHROPIC[1]]);
  assert.equal(run.listCalls, 2);
  assert.deepEqual(run.printed, []);
});

test('the list succeeds and holds none of the preferences: the provider fails as before, with no model call and no walk', async () => {
  stub = { list: () => ({ status: 200, body: { data: [{ id: 'unrelated' }] } }), chat: () => openaiPong };
  const run = await smoke({ OPENAI_API_KEY: FAKE_KEY });
  assert.deepEqual(run.result, { ran: 1, failed: 1, retired: 0 });
  assert.match(run.out, /FAIL {2}openai: could not choose a model: the provider lists 1 model\(s\), none of the preferred ones .* — set SMOKE_OPENAI_MODEL/);
  assert.equal(run.chat.length, 0);
  assert.ok(!/walk|without a model list/.test(run.out), run.out);
});

test('list refused with 403, the first two preferences are "model not found", the third answers: the provider passes on the third', async () => {
  stub = {
    list: listRefused,
    chat: chatByModel({
      // One by status and code, one by a 400 whose message says it of the asked name.
      [OPENAI[1]]: (model) => ({ status: 400, body: { error: { message: `The model \`${model}\` has been deprecated; key ${FAKE_KEY}`, type: 'invalid_request_error', code: null } } }),
      [OPENAI[2]]: openaiPong,
    }),
  };
  const run = await smoke({ OPENAI_API_KEY: FAKE_KEY });

  assert.deepEqual(run.result, { ran: 1, failed: 0, retired: 0 });
  // Three chat calls, in the order of the preferences, each with the unchanged token limit.
  assert.deepEqual(run.asked, OPENAI.slice(0, 3));
  assert.ok(run.chat.every((r) => JSON.parse(r.body).max_completion_tokens === 512));
  assert.equal(run.listCalls, 1);

  // One line says what the list call answered.
  const said = run.lines.filter((l) => l.includes('no model list'));
  assert.equal(said.length, 1, run.out);
  assert.match(said[0], /openai: no model list \(model list call failed: HTTP 403\)/);
  // Two lines name the two passed over, one line each.
  const passedOver = run.lines.filter((l) => l.includes('passed over'));
  assert.equal(passedOver.length, 2, run.out);
  assert.ok(passedOver[0].includes(`(${OPENAI[0]}, preference 1 of ${OPENAI.length}`), passedOver[0]);
  assert.match(passedOver[0], /retired or unknown \(HTTP 404: /);
  assert.ok(passedOver[1].includes(`(${OPENAI[1]}, preference 2 of ${OPENAI.length}`), passedOver[1]);
  assert.match(passedOver[1], /retired or unknown \(HTTP 400: /);
  assert.ok(passedOver.every((l) => !l.includes('\n') && !l.includes('FAIL')));
  // The provider's own error line is not printed beside them.
  assert.deepEqual(run.printed, []);
  // The pass names the model that answered and says it was found by the walk.
  const pass = run.lines.filter((l) => l.includes('PASS'));
  assert.equal(pass.length, 1, run.out);
  assert.ok(pass[0].includes(`(${OPENAI[2]}, preference 3 of ${OPENAI.length}`), pass[0]);
  assert.ok(pass[0].endsWith(`PASS -> "pong" (${OPENAI[2]} answered, found by the walk)`), pass[0]);
  // The names passed over are not in the failure count.
  assert.ok(!run.out.includes('FAIL'), run.out);
  assert.equal(run.lines.at(-1), '\nResults: 1/1 providers passed');
});

test('list refused with 403, the first preference answers 400 about a request parameter: the provider fails at once, after exactly one chat call', async () => {
  stub = {
    list: listRefused,
    chat: () => ({
      status: 400,
      body: { error: { message: `Unsupported parameter: 'max_completion_tokens' is not supported with this model; key ${FAKE_KEY}`, type: 'invalid_request_error', param: 'max_completion_tokens', code: 'unsupported_parameter' } },
    }),
  };
  const run = await smoke({ OPENAI_API_KEY: FAKE_KEY });

  assert.deepEqual(run.result, { ran: 1, failed: 1, retired: 0 });
  assert.deepEqual(run.asked, [OPENAI[0]]);
  assert.ok(!run.out.includes('passed over'), run.out);
  const fail = run.lines.filter((l) => l.includes('FAIL') && l.includes('openai ('));
  assert.equal(fail.length, 1, run.out);
  assert.ok(fail[0].includes(`(${OPENAI[0]}, preference 1 of ${OPENAI.length}`), fail[0]);
  assert.match(fail[0], /FAIL \(no completion returned — see \[LLM\] Error above\)$/);
  // The provider's error line is passed on, with the key struck out.
  assert.equal(run.printed.length, 1);
  assert.match(run.printed[0], /\[LLM\] Error: OpenAI API error 400: .*Unsupported parameter/);
  assert.match(run.out, /0\/1 providers passed \(1 FAILED: 0 because the model is retired or unknown, 1 for another reason\)/);
});

test('in the walk, an ordinary failed call after a name was passed over still fails at once: a refused key is not walked past', async () => {
  for (const [label, refusal] of [
    ['bad key', { status: 401, body: { error: { message: `Incorrect API key provided: ${FAKE_KEY}`, type: 'invalid_request_error', code: 'invalid_api_key' } } }],
    ['key may not call the chat endpoint', { status: 403, body: { error: { message: 'You have insufficient permissions for this operation. Missing scopes: model.request.', type: 'invalid_request_error', code: null } } }],
    ['rate limit', { status: 429, body: { error: { message: 'Rate limit reached.', type: 'rate_limit_error', code: null } } }],
    ['server error', { status: 500, body: 'upstream broke' }],
    ['empty completion', { status: 200, body: { choices: [{ message: { content: '' } }] } }],
  ]) {
    stub = { list: listRefused, chat: chatByModel({ [OPENAI[1]]: refusal, [OPENAI[2]]: openaiPong }) };
    const run = await smoke({ OPENAI_API_KEY: FAKE_KEY });
    assert.deepEqual(run.result, { ran: 1, failed: 1, retired: 0 }, label);
    assert.deepEqual(run.asked, OPENAI.slice(0, 2), label);
    assert.equal(run.lines.filter((l) => l.includes('passed over')).length, 1, label);
    assert.ok(!run.out.includes('PASS'), label);
    assert.match(run.out, /1 FAILED: 0 because the model is retired or unknown, 1 for another reason/, label);
  }
});

test('list refused, every preference retired or unknown: the provider fails with one line that names the override variable and MODEL_PREFERENCES', async () => {
  stub = { list: listRefused, chat: chatByModel({}) };
  const run = await smoke({ OPENAI_API_KEY: FAKE_KEY });

  assert.deepEqual(run.result, { ran: 1, failed: 1, retired: 1 });
  // At most one call per preference.
  assert.deepEqual(run.asked, OPENAI);
  assert.equal(run.lines.filter((l) => l.includes('passed over')).length, OPENAI.length);
  const fail = run.lines.filter((l) => l.includes('FAIL  '));
  assert.equal(fail.length, 1, run.out);
  assert.match(fail[0], /^ {2}FAIL {2}openai: every preferred model is retired or unknown/);
  assert.ok(fail[0].includes(OPENAI.join(', ')), fail[0]);
  assert.match(fail[0], /SMOKE_OPENAI_MODEL/);
  assert.match(fail[0], /MODEL_PREFERENCES/);
  assert.ok(!fail[0].includes('\n'));
  assert.match(run.out, /0\/1 providers passed \(1 FAILED: 1 because the model is retired or unknown, 0 for another reason\)/);
});

test('the list call times out, answers 500, or answers something that is not a list: the walk is used the same way', async () => {
  const cases = [
    ['no answer in time', () => ({ hang: true }), 'no answer within 150 ms'],
    ['HTTP 500', () => ({ status: 500, body: { error: { message: `broken; key ${FAKE_KEY}` } } }), 'HTTP 500'],
    ['HTTP 401', () => ({ status: 401, body: { error: { message: 'no' } } }), 'HTTP 401'],
    ['not JSON', () => ({ status: 200, body: '<html>not a list</html>' }), 'the answer is not JSON'],
    ['JSON without a list', () => ({ status: 200, body: { object: 'error', models: [] } }), 'the answer holds no model list'],
  ];
  for (const [label, list, said] of cases) {
    stub = { list, chat: chatByModel({ [OPENAI[1]]: openaiPong }) };
    const run = await smoke({ OPENAI_API_KEY: FAKE_KEY }, { listTimeoutMs: 150 });
    assert.deepEqual(run.result, { ran: 1, failed: 0, retired: 0 }, label);
    assert.ok(run.lines.includes(`  ....  openai: no model list (model list call failed: ${said}) — asking the ${OPENAI.length} preferred model(s) in order, one call each`), run.out);
    assert.deepEqual(run.asked, OPENAI.slice(0, 2), label);
    assert.equal(run.lines.filter((l) => l.includes('passed over')).length, 1, label);
    assert.ok(run.out.includes(`PASS -> "pong" (${OPENAI[1]} answered, found by the walk)`), run.out);
  }
});

test('one provider may not read its list and is walked, the other lists and is asked as before; both pass', async () => {
  stub = {
    list: (req) => (req.headers['x-api-key']
      ? { status: 200, body: { data: [{ id: ANTHROPIC[0] }] } }
      : listRefused()),
    chat: (req, raw) => (req.url.startsWith('/api.openai.com/') ? openaiPong : anthropicPong),
  };
  const run = await smoke({ OPENAI_API_KEY: FAKE_KEY, ANTHROPIC_API_KEY: FAKE_KEY }, { providers: ['openai', 'anthropic'] });
  assert.deepEqual(run.result, { ran: 2, failed: 0, retired: 0 });
  assert.deepEqual(run.lines, [
    'Live LLM smoke\n==============\n',
    `  ....  openai: no model list (model list call failed: HTTP 403) — asking the ${OPENAI.length} preferred model(s) in order, one call each`,
    `  ....  openai (${OPENAI[0]}, preference 1 of ${OPENAI.length}, asked without a model list) ... PASS -> "pong" (${OPENAI[0]} answered, found by the walk)`,
    `  ....  anthropic (${ANTHROPIC[0]}, first preference the provider lists) ... PASS -> "pong"`,
    '\nResults: 2/2 providers passed',
  ]);
  assert.deepEqual(run.asked, [OPENAI[0], ANTHROPIC[0]]);
});

test('the walk goes through the same call for the second provider, with its own error shape', async () => {
  stub = {
    list: () => ({ status: 403, body: { type: 'error', error: { type: 'permission_error', message: 'no' } } }),
    chat: (req, raw) => {
      const { model, max_tokens: maxTokens } = JSON.parse(raw);
      assert.equal(maxTokens, 512);
      return model === ANTHROPIC[0]
        ? { status: 404, body: { type: 'error', error: { type: 'not_found_error', message: `model: ${model}` } } }
        : anthropicPong;
    },
  };
  const run = await smoke({ ANTHROPIC_API_KEY: FAKE_KEY }, { providers: ['anthropic'] });
  assert.deepEqual(run.result, { ran: 1, failed: 0, retired: 0 });
  assert.deepEqual(run.asked, ANTHROPIC.slice(0, 2));
  assert.ok(run.chat.every((r) => r.url === '/api.anthropic.com/v1/messages'));
  assert.ok(run.out.includes(`PASS -> "pong" (${ANTHROPIC[1]} answered, found by the walk)`), run.out);
});

test('an override is asked for as given, with no list call and no walk', async () => {
  for (const chat of [openaiPong, modelNotFound('my-own-model')]) {
    stub = { list: listRefused, chat: () => chat };
    const run = await smoke({ OPENAI_API_KEY: FAKE_KEY, SMOKE_OPENAI_MODEL: 'my-own-model' });
    assert.equal(run.listCalls, 0);
    assert.deepEqual(run.asked, ['my-own-model']);
    assert.ok(run.out.includes('openai (my-own-model, from SMOKE_OPENAI_MODEL) ... '), run.out);
    assert.ok(!/walk|without a model list|passed over/.test(run.out), run.out);
    if (chat === openaiPong) {
      assert.deepEqual(run.result, { ran: 1, failed: 0, retired: 0 });
    } else {
      // A retired override fails as before; no other name is asked in its place.
      assert.deepEqual(run.result, { ran: 1, failed: 1, retired: 1 });
      assert.match(run.out, /FAIL \(MODEL RETIRED OR UNKNOWN: openai does not serve "my-own-model" \(HTTP 404\)/);
    }
  }
});

test('the key is in no printed line when a provider echoes it, whole or cut off at the end of its error text', async () => {
  // callLLM keeps the first 200 characters of an error body: place the key across that cut.
  const cutAcross = (lead) => {
    const open = `{"error":{"message":"${lead}`;
    return `${open}${'x'.repeat(200 - open.length - 12)}${FAKE_KEY}"}}`;
  };
  for (const [label, chat, failed] of [
    ['whole, in a passed-over reply', chatByModel({
      [OPENAI[0]]: (model) => ({ status: 404, body: { error: { message: `The model \`${model}\` does not exist for key ${FAKE_KEY}`, code: 'model_not_found' } } }),
      [OPENAI[1]]: openaiPong,
    }), 0],
    ['cut off, in a passed-over reply', chatByModel({
      [OPENAI[0]]: (model) => ({ status: 404, body: cutAcross(`The model ${model} does not exist. `) }),
      [OPENAI[1]]: openaiPong,
    }), 0],
    ['whole, in an ordinary failure', () => ({ status: 401, body: { error: { message: `Incorrect API key provided: ${FAKE_KEY}`, code: 'invalid_api_key' } } }), 1],
    ['cut off, in an ordinary failure', () => ({ status: 401, body: cutAcross('Incorrect API key provided. ') }), 1],
  ]) {
    stub = { list: listRefused, chat };
    // `smoke` fails when the whole key is in a line; the head of it is looked for here.
    const run = await smoke({ OPENAI_API_KEY: FAKE_KEY });
    assert.equal(run.result.failed, failed, label);
    const everything = [...run.lines, ...run.printed].join('\n');
    assert.ok(!everything.includes(FAKE_KEY.slice(0, 8)), `${label}: ${everything}`);
    if (failed) assert.match(run.printed.join('\n'), /\[key redacted\]/, label);
  }
});

test('with no key set the script skips every provider, makes no call and exits 0', () => {
  const env = { PATH: process.env.PATH, HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' };
  const r = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /SKIP {2}openai/);
  assert.match(r.stdout, /SKIP {2}anthropic/);
  assert.match(r.stdout, /0\/0 providers passed/);
});
