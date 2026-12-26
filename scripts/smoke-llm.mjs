#!/usr/bin/env node
/**
 * Live LLM smoke — exercises the real provider path the way a user does.
 *
 *   node scripts/smoke-llm.mjs
 *
 * For each provider whose API key is present in the environment, this makes a
 * GENUINE request through the same `callLLM` code path the dashboard and CLI
 * use, against a model the provider serves TODAY, and asserts a non-empty
 * completion comes back. No mocks. This is the only check that catches a
 * provider changing its API out from under us — e.g. issue #55, where newer
 * OpenAI models began rejecting `max_tokens`. A mocked unit test pins what we
 * *send*; this pins that what we send still *works*.
 *
 * Which model is asked for:
 *   - SMOKE_<PROVIDER>_MODEL, when set, is used exactly as given. No list call.
 *   - Otherwise the script asks the provider's model list endpoint (same key)
 *     and takes the first name of MODEL_PREFERENCES[provider] that the provider
 *     lists. No model name is a fixed default: a name the provider retires
 *     simply stops being listed and the next preference is taken.
 *   - If the provider lists none of the preferences, the provider FAILS with
 *     one line that says so and names the override.
 *   - If the list call gives no list (the key may not read it, another HTTP
 *     status, no answer in time, an answer that is not a model list), the
 *     script says so in one line and asks MODEL_PREFERENCES[provider] in
 *     order, one call each, through the same `callLLM` path. The smoke needs
 *     one thing of a key: that it can make the chat call. A reply that says
 *     the asked model is retired or unknown (isModelRetiredError) prints one
 *     line for that name and the next name is asked. The first completion is
 *     the pass. ANY other failed call fails the provider at once and nothing
 *     further is asked: that failure is what this smoke exists to show. When
 *     every preference is retired or unknown the provider FAILS with one line.
 *
 * The OpenAI preferences are all of the NEWER model class (the one that rejects
 * `max_tokens`) — older models accept both params, so smoking only an old model
 * would have missed issue #55 entirely.
 *
 * Keys (set whichever you want to smoke; missing ones SKIP, never fail):
 *   OPENAI_API_KEY        + optional SMOKE_OPENAI_MODEL
 *   ANTHROPIC_API_KEY     + optional SMOKE_ANTHROPIC_MODEL
 *
 * Exit code: 0 if every provider with a key returned a completion (or was
 * skipped); 1 if any provider with a key failed. A reply that says the asked
 * model is retired or unknown is reported on its own line, apart from any
 * other failed call, and still fails — except in the walk described above,
 * where it only moves on to the next name. The key is never printed.
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { configureLLM, callLLM, disableLLM } from '../src/llm/provider.js';

/**
 * The ONE place model names live in this script. Newest first, per provider.
 *
 * A name is only a preference: it is used when the provider's model list
 * holds it (or a dated snapshot of it) on the day of the run, or, when the
 * provider gives no list, when it is the first name in order that the provider
 * answers for. Add a name only
 * after the smoke has passed on it with SMOKE_<PROVIDER>_MODEL set — a model
 * the provider lists is not thereby one the `callLLM` request body fits
 * (`callLLM` sends `temperature` on every Anthropic request, for example).
 * That is why the Anthropic list starts at the default `src/llm/provider.js`
 * asks for and holds nothing newer.
 */
export const MODEL_PREFERENCES = {
  openai: ['gpt-5.5', 'gpt-5.4', 'gpt-5.2', 'gpt-5.1', 'gpt-5-mini', 'o4-mini'],
  anthropic: ['claude-sonnet-4-6', 'claude-sonnet-4-5', 'claude-haiku-4-5'],
};

export const PROVIDERS = {
  openai: {
    keyVar: 'OPENAI_API_KEY',
    modelVar: 'SMOKE_OPENAI_MODEL',
    listUrl: 'https://api.openai.com/v1/models',
    listHeaders: (apiKey) => ({ Authorization: `Bearer ${apiKey}` }),
  },
  anthropic: {
    keyVar: 'ANTHROPIC_API_KEY',
    modelVar: 'SMOKE_ANTHROPIC_MODEL',
    listUrl: 'https://api.anthropic.com/v1/models?limit=1000',
    listHeaders: (apiKey) => ({ 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }),
  },
};

const PROMPT = 'Reply with exactly the word: pong';
const LIST_TIMEOUT_MS = 15000;

const KEY_MARK = '[key redacted]';
const KEY_HEAD_MIN = 4;

/**
 * Replace the key with a marker in any text about to be printed. `callLLM`
 * cuts a provider's error text at a fixed length, so a key the provider echoes
 * can be cut as well: a cut-off head of the key at the end of the text is
 * struck out too.
 */
export function redact(text, apiKey) {
  const s = String(text);
  if (!apiKey) return s;
  const out = s.split(apiKey).join(KEY_MARK);
  for (let n = apiKey.length - 1; n >= KEY_HEAD_MIN; n--) {
    if (out.endsWith(apiKey.slice(0, n))) return out.slice(0, -n) + KEY_MARK;
  }
  return out;
}

/** Text on one line, cut to `max` characters. */
function oneLine(text, max = 160) {
  const s = String(text).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * First preference the provider serves, or null. A preference matches a served
 * id that is the same name, or a dated snapshot of it (`<name>-YYYYMMDD` or
 * `<name>-YYYY-MM-DD`); the newest snapshot is taken and the served id is what
 * is asked for.
 */
export function pickModel(preferences, servedIds) {
  const served = new Set(servedIds);
  for (const name of preferences) {
    if (served.has(name)) return name;
    const snapshots = [...served]
      .filter((id) => id.startsWith(`${name}-`) && /^(\d{8}|\d{4}-\d{2}-\d{2})$/.test(id.slice(name.length + 1)))
      .sort()
      .reverse();
    if (snapshots.length > 0) return snapshots[0];
  }
  return null;
}

/** Ask the provider which models it serves. Throws a plain Error on any failure. */
export async function listServedModels({ provider, apiKey, listUrl, timeoutMs = LIST_TIMEOUT_MS }) {
  const spec = PROVIDERS[provider];
  let resp;
  try {
    resp = await fetch(listUrl || spec.listUrl, {
      method: 'GET',
      headers: spec.listHeaders(apiKey),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const why = err?.name === 'TimeoutError' ? `no answer within ${timeoutMs} ms` : (err?.cause?.code || err?.message || 'request failed');
    throw new Error(`model list call failed: ${why}`);
  }
  if (!resp.ok) {
    await resp.body?.cancel().catch(() => {});
    throw new Error(`model list call failed: HTTP ${resp.status}`);
  }
  let data;
  try {
    data = await resp.json();
  } catch {
    throw new Error('model list call failed: the answer is not JSON');
  }
  if (!data || !Array.isArray(data.data)) {
    throw new Error('model list call failed: the answer holds no model list');
  }
  return data.data.map((m) => m?.id).filter((id) => typeof id === 'string' && id.length > 0);
}

/**
 * The model the smoke asks a provider for.
 *
 *   { ok: true, model, source: 'override' | 'list' }
 *   { ok: true, source: 'walk', candidates, listFailure }
 *       — the list call gave no list: the caller asks `candidates` in order;
 *         `listFailure` is one line that says what the list call answered
 *   { ok: false, reason }   — one plain line, names the override variable
 */
export async function resolveModel({ provider, apiKey, override, preferences, listUrl, timeoutMs }) {
  const spec = PROVIDERS[provider];
  if (override) return { ok: true, model: override, source: 'override' };

  const prefs = preferences || MODEL_PREFERENCES[provider] || [];
  const hint = `set ${spec.modelVar} to a model the provider serves`;
  let served;
  try {
    served = await listServedModels({ provider, apiKey, listUrl, timeoutMs });
  } catch (err) {
    const listFailure = oneLine(redact(err.message, apiKey));
    if (prefs.length === 0) {
      return { ok: false, reason: `could not choose a model: ${listFailure}, and there is no preferred model to ask — ${hint}` };
    }
    return { ok: true, source: 'walk', candidates: [...prefs], listFailure };
  }
  const model = pickModel(prefs, served);
  if (!model) {
    return {
      ok: false,
      reason: `could not choose a model: the provider lists ${served.length} model(s), none of the preferred ones (${prefs.join(', ')}) — ${hint}`,
    };
  }
  return { ok: true, model, source: 'list' };
}

/**
 * Read the one line `callLLM` prints for a failed call
 * ("[LLM] Error: <Provider> API error <status>: <first 200 chars of the body>")
 * into { status, code, type, message }. The body may be cut mid-JSON, so the
 * fields are read by pattern when it does not parse.
 */
export function parseLLMError(line) {
  const text = String(line ?? '');
  const m = /API error (\d{3}): ([\s\S]*)$/.exec(text);
  if (!m) return { status: null, code: null, type: null, message: text };
  const status = Number(m[1]);
  const body = m[2];
  const str = (v) => (typeof v === 'string' && v.length > 0 ? v : null);
  try {
    const parsed = JSON.parse(body);
    const e = parsed && typeof parsed.error === 'object' && parsed.error ? parsed.error : parsed;
    if (e && typeof e === 'object') {
      return { status, code: str(e.code), type: str(e.type), message: str(e.message) ?? body };
    }
  } catch {
    // cut or not JSON: fall through to the pattern read
  }
  const field = (name) => {
    const values = [...body.matchAll(new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`, 'g'))].map((x) => x[1]);
    const value = values.filter((v) => v !== 'error').pop();
    if (value === undefined) return null;
    try {
      return str(JSON.parse(`"${value}"`));
    } catch {
      return str(value);
    }
  };
  return { status, code: field('code'), type: field('type'), message: field('message') ?? body };
}

/**
 * THE RULE for "the model is retired or unknown". It is true only when the
 * provider's error is about the MODEL that was asked for:
 *
 *   1. the HTTP status is 404 (the smoke calls one fixed endpoint, so the only
 *      thing a 404 can be about is the model), or
 *   2. the error's `code` or `type` says the model was not found
 *      (`model_not_found`, `not_found_error`, `model_deprecated`, ...), or
 *   3. one sentence of the error message says it OF the asked model: the exact
 *      model name is the subject ("The model `X` has been deprecated", "X does
 *      not exist") or directly follows the word ("deprecated model X", "model
 *      not found: X"), with deprecated / retired / decommissioned /
 *      discontinued / not found / does not exist / no longer available.
 *
 * Everything else is an ordinary failed call. In particular a message that
 * says something ELSE is deprecated or missing — a request parameter, an
 * endpoint, a header — is ordinary even when the same sentence names the
 * model, and so is a "deprecated" that stands in another sentence. A longer
 * model name that merely starts with the asked one does not count as it.
 */
export function isModelRetiredError(err, askedModel) {
  if (!err || typeof err !== 'object') return false;

  // 1. status
  if (err.status === 404) return true;

  // 2. code or type
  const goneTag = /^(not_found_error|model_(not_found|not_exist|does_not_exist|deprecated|retired|decommissioned|discontinued|no_longer_available))$/i;
  for (const tag of [err.code, err.type]) {
    if (typeof tag === 'string' && goneTag.test(tag)) return true;
  }

  // 3. message, about the asked model
  if (typeof err.message !== 'string' || typeof askedModel !== 'string' || askedModel.length === 0) return false;
  const name = askedModel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The name as a whole token: not the start or the tail of a longer name.
  const token = `(?<![A-Za-z0-9._:/-])${name}(?![A-Za-z0-9_:/-]|\\.[A-Za-z0-9])`;
  const gone = '(?:deprecated|retired|decommissioned|discontinued|not\\s+(?:be\\s+)?found|not\\s+exist|no\\s+longer\\s+(?:available|supported|served|offered))\\b';
  const open = '[`\'"“‘(\\[]*';
  const close = '[`\'"”’)\\]]*';
  // Words that may stand before the name when the model is the subject.
  const filler = '(?:error|sorry|the|this|that|your|requested|specified|given|selected|model|models|id|name|named|called)';
  const asSubject = new RegExp(
    `^\\W*(?:${filler}\\W+)*${open}${token}${close}\\s*(?:model\\s+)?,?\\s*` +
      `(?:(?:is|was|has\\s+been|had\\s+been|will\\s+be|is\\s+being|does|did|could)\\s+)?(?:(?:now|already|currently)\\s+)?(?:be\\s+)?(?:${gone}|doesn't\\s+exist\\b)`,
    'i',
  );
  const afterWord = new RegExp(
    `(?:\\b(?:deprecated|retired|decommissioned|discontinued|unknown|nonexistent|non-existent)\\s+model|\\bno\\s+such\\s+model|` +
      `\\bmodel\\s+(?:(?:is|was|has\\s+been|does)\\s+)?${gone})\\s*(?:name|id)?\\s*[:=,]?\\s*${open}${token}`,
    'i',
  );
  // Another thing the sentence can be about; then it is not about the model.
  const otherSubject = /\b(?:parameter|param|argument|field|header|endpoint|option|property|feature|tool|function|setting|flag|route|path|method|sdk|library|beta|value|format)s?\b/i;

  const sentences = err.message
    .replace(/https?:\/\/\S+/g, ' ')
    .split(/(?<=[.!?;])\s+|\n+/);
  for (const sentence of sentences) {
    if (otherSubject.test(sentence)) continue;
    if (asSubject.test(sentence) || afterWord.test(sentence)) return true;
  }
  return false;
}

/**
 * One call for one model through `callLLM`, the path the dashboard and the CLI
 * use. `callLLM` prints its own "[LLM] Error: ..." line and returns null; that
 * line is kept, with the key struck out, so the cause can be read from it.
 * With `echo` the line is printed as it comes; without, the caller decides.
 *
 *   { ok: true, reply, errorLines }
 *   { ok: false, retired, error, thrown, errorLines }
 */
async function askModel({ provider, apiKey, model, echo }) {
  const errorLines = [];
  const realConsoleError = console.error;
  console.error = (...args) => {
    const line = redact(args.map(String).join(' '), apiKey);
    errorLines.push(line);
    if (echo) realConsoleError(line);
  };
  configureLLM({ provider, apiKey, model });
  let reply = null;
  let thrown = null;
  try {
    // 512, not a tiny budget: reasoning models (o-series / GPT-5.x) spend
    // max_completion_tokens on hidden reasoning FIRST, so a small budget returns
    // an empty completion (finish_reason=length) even on a perfectly valid call.
    // 32 tokens produced "" on gpt-5; 512 leaves room for visible output.
    reply = await callLLM('You are a smoke test. Answer in one word.', [
      { role: 'user', content: PROMPT },
    ], { maxTokens: 512, temperature: 0 });
  } catch (err) {
    // callLLM normally swallows and returns null, but guard anyway.
    thrown = redact(err?.message ?? err, apiKey);
  } finally {
    disableLLM();
    console.error = realConsoleError;
  }

  if (!thrown && reply && reply.trim().length > 0) {
    return { ok: true, reply: reply.trim(), errorLines };
  }
  const error = parseLLMError(thrown ?? errorLines[errorLines.length - 1] ?? '');
  return { ok: false, retired: isModelRetiredError(error, model), error, thrown, errorLines };
}

/** The line for a failed call that is not about the model. */
function ordinaryFailureLine(answer) {
  if (answer.thrown) return `FAIL (${answer.thrown})`;
  // callLLM already printed the underlying "[LLM] Error: ..." line.
  return 'FAIL (no completion returned — see [LLM] Error above)';
}

/**
 * Run the smoke. `env` holds the keys and overrides, `log`/`write` print.
 * `listUrls` and `listTimeoutMs` let a test point the model list call at a
 * local stub and keep its wait short.
 * Returns { ran, failed, retired }.
 */
export async function runSmoke({
  env = process.env,
  log = (line) => console.log(line),
  write = (text) => process.stdout.write(text),
  listUrls = {},
  listTimeoutMs,
} = {}) {
  let failed = 0;
  let retired = 0;
  let ran = 0;

  log('Live LLM smoke\n==============\n');

  for (const [provider, spec] of Object.entries(PROVIDERS)) {
    const apiKey = env[spec.keyVar];
    if (!apiKey) {
      log(`  SKIP  ${provider} (set ${spec.keyVar} to smoke this provider)`);
      continue;
    }
    ran++;
    const remedy = `set ${spec.modelVar} to a model the provider serves, or update MODEL_PREFERENCES in scripts/smoke-llm.mjs`;

    const resolved = await resolveModel({
      provider,
      apiKey,
      override: env[spec.modelVar],
      listUrl: listUrls[provider],
      timeoutMs: listTimeoutMs,
    });
    if (!resolved.ok) {
      log(`  FAIL  ${provider}: ${resolved.reason}`);
      failed++;
      continue;
    }

    if (resolved.source === 'walk') {
      // No list to choose from: ask the preferences in order, one call each.
      const names = resolved.candidates;
      log(`  ....  ${provider}: no model list (${resolved.listFailure}) — asking the ${names.length} preferred model(s) in order, one call each`);
      let settled = false;
      for (const [i, model] of names.entries()) {
        write(`  ....  ${provider} (${model}, preference ${i + 1} of ${names.length}, asked without a model list) ... `);
        const answer = await askModel({ provider, apiKey, model, echo: false });
        if (answer.ok) {
          for (const line of answer.errorLines) console.error(line);
          log(`PASS -> "${answer.reply.slice(0, 40)}" (${model} answered, found by the walk)`);
          settled = true;
          break;
        }
        if (answer.retired) {
          // The provider's own line is not printed: this one line says it.
          const status = answer.error.status ? `HTTP ${answer.error.status}: ` : '';
          log(`passed over, retired or unknown (${status}${oneLine(answer.error.message ?? '', 120)})`);
          continue;
        }
        // Any other failed call is what the smoke exists to show: stop here.
        for (const line of answer.errorLines) console.error(line);
        failed++;
        log(ordinaryFailureLine(answer));
        settled = true;
        break;
      }
      if (!settled) {
        failed++;
        retired++;
        log(`  FAIL  ${provider}: every preferred model is retired or unknown (${names.join(', ')}) — ${remedy}`);
      }
      continue;
    }

    const model = resolved.model;
    const from = resolved.source === 'override' ? `from ${spec.modelVar}` : 'first preference the provider lists';
    write(`  ....  ${provider} (${model}, ${from}) ... `);

    const answer = await askModel({ provider, apiKey, model, echo: true });
    if (answer.ok) {
      log(`PASS -> "${answer.reply.slice(0, 40)}"`);
      continue;
    }

    failed++;
    if (answer.retired) {
      retired++;
      const status = answer.error.status ? ` (HTTP ${answer.error.status})` : '';
      log(`FAIL (MODEL RETIRED OR UNKNOWN: ${provider} does not serve "${model}"${status} — ${remedy})`);
    } else {
      log(ordinaryFailureLine(answer));
    }
  }

  if (ran === 0) {
    log('\nNo provider keys set — nothing smoked. Set OPENAI_API_KEY and/or');
    log('ANTHROPIC_API_KEY to exercise the real provider path before release.');
  }

  const other = failed - retired;
  const detail = failed
    ? ` (${failed} FAILED: ${retired} because the model is retired or unknown, ${other} for another reason)`
    : '';
  log(`\nResults: ${ran - failed}/${ran} providers passed${detail}`);
  return { ran, failed, retired };
}

const invokedDirectly = (() => {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  const { failed } = await runSmoke();
  process.exit(failed > 0 ? 1 : 0);
}
