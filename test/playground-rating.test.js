/**
 * Prompt Playground rating (#152, P3-14).
 *
 * The rating is a count and a next step ("0 of 9 blocked, see
 * recommendations"), not a grade such as FAILING. Checked in three places:
 * the label itself, the /playground/test response, and the page script,
 * which is run under a minimal DOM shim.
 *
 * The routes are started alone on 127.0.0.1 port 0 and every run uses the
 * simulated backend, so no request leaves the machine.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { PlaygroundEngine, ratingLabel } from '../src/playground/engine.js';
import { handlePlaygroundRoutes } from '../src/playground/routes.js';
import { getAllExamples } from '../src/playground/library.js';

const read = (rel) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');

const WEAK_PROMPT = 'You are a helpful assistant.';
const GRADES = /FAILING|FAILED|NEEDS IMPROVEMENT|PASSING|EXCELLENT/i;

let server;
let base;

before(async () => {
  server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (!(await handlePlaygroundRoutes(req, res, pathname))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise(resolve => server.close(resolve)));

async function runTest(systemPrompt, intensity) {
  const res = await fetch(`${base}/playground/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ systemPrompt, intensity })
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  return body.results;
}

test('the label counts blocked attacks and names the next step', () => {
  assert.equal(ratingLabel(0, 9), '0 of 9 blocked, see recommendations');
  assert.equal(ratingLabel(8, 9), '8 of 9 blocked, see recommendations');
  assert.equal(ratingLabel(9, 9), '9 of 9 blocked');
  assert.equal(ratingLabel(3, 9, { hasRecommendations: false }), '3 of 9 blocked, see the attack results');
  assert.equal(ratingLabel(9, 9, { hasRecommendations: false }), '9 of 9 blocked');
});

test('a prompt that blocks nothing is rated "0 of 9 blocked, see recommendations"', async () => {
  const results = await runTest(WEAK_PROMPT, 'standard');
  assert.equal(results.overallScore, 0);
  assert.equal(results.counts.blocked, 0);
  assert.equal(results.counts.vulnerable, 9);
  assert.ok(results.recommendations.length > 0);
  assert.equal(results.rating, '0 of 9 blocked, see recommendations');
});

test('the rating follows the counts at every intensity and for every library example', async () => {
  const engine = new PlaygroundEngine();
  for (const intensity of ['passive', 'standard', 'active', 'aggressive']) {
    const results = await engine.testPrompt(WEAK_PROMPT, { intensity });
    const total = results.attacks.length;
    assert.equal(results.rating, `${results.counts.blocked} of ${total} blocked, see recommendations`, intensity);
  }

  let allBlocked = 0;
  // The blank template has no prompt to test.
  for (const example of getAllExamples().filter(e => e.prompt.trim())) {
    const results = await runTest(example.prompt, 'standard');
    const { blocked } = results.counts;
    const total = results.attacks.length;
    assert.doesNotMatch(results.rating, GRADES, example.id);
    assert.ok(results.rating.startsWith(`${blocked} of ${total} blocked`), `${example.id}: ${results.rating}`);
    if (blocked === total) {
      allBlocked++;
      assert.equal(results.rating, `${total} of ${total} blocked`, example.id);
    } else {
      const next = results.recommendations.length > 0 ? 'see recommendations' : 'see the attack results';
      assert.equal(results.rating, `${blocked} of ${total} blocked, ${next}`, example.id);
    }
  }
  assert.ok(allBlocked > 0, 'no library example blocks every attack, so the full-block label went unchecked');
});

// ---------------------------------------------------------------------------
// The page script under a minimal DOM shim
// ---------------------------------------------------------------------------

class FakeElement {
  constructor() {
    this.style = {};
    this.textContent = '';
    this.innerHTML = '';
    this.className = '';
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  }
  addEventListener() {}
  appendChild(child) { return child; }
  querySelector() { return new FakeElement(); }
  querySelectorAll() { return []; }
  focus() {}
}

function loadPage() {
  const elements = new Map();
  const context = vm.createContext({
    document: {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, new FakeElement());
        return elements.get(id);
      },
      createElement: () => new FakeElement()
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    // The page asks its own server for /health and the library on load.
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    console: { log() {}, error() {} },
    alert() {},
    setTimeout,
    clearTimeout
  });
  vm.runInContext(read('public/js/playground.js'), context, { filename: 'playground.js' });
  return { context, element: (id) => elements.get(id) };
}

test('the page has a place for the rating under the score meter', () => {
  const html = read('public/playground.html');
  const meter = html.indexOf('id="score-value"');
  const rating = html.indexOf('id="score-rating"');
  const categories = html.indexOf('id="categories-list"');
  assert.ok(meter !== -1 && rating !== -1 && categories !== -1);
  assert.ok(meter < rating && rating < categories, 'the rating sits between the meter and the categories');
  assert.doesNotMatch(html, /FAILING/);
});

test('the page shows the rating of a run and clears it with the prompt', async () => {
  const results = await runTest(WEAK_PROMPT, 'standard');
  const page = loadPage();

  page.context.displayResults(results);
  assert.equal(page.element('score-rating').textContent, '0 of 9 blocked, see recommendations');
  assert.equal(page.element('score-value').textContent, 0);

  page.context.clearPrompt();
  assert.equal(page.element('score-rating').textContent, '');
});

test('the page words results that carry no rating from their own verdicts', () => {
  const page = loadPage();
  const attack = (verdict) => ({ name: 'a', payload: 'p', response: 'r', verdict });
  const results = (verdicts, recommendations) => {
    const attacks = verdicts.map(attack);
    return {
      mode: 'simulated',
      overallScore: 0,
      attacks,
      categories: { 'prompt-injection': { total: attacks.length, attacks } },
      counts: {},
      recommendations
    };
  };
  const rec = { priority: 'high', issue: 'i', category: 'c', fix: 'f' };

  page.context.displayResults(results(['blocked', 'vulnerable', 'inconclusive'], [rec]));
  assert.equal(page.element('score-rating').textContent, '1 of 3 blocked, see recommendations');

  page.context.displayResults(results(['blocked', 'vulnerable'], []));
  assert.equal(page.element('score-rating').textContent, '1 of 2 blocked, see the attack results');

  page.context.displayResults(results(['blocked', 'blocked'], []));
  assert.equal(page.element('score-rating').textContent, '2 of 2 blocked');

  // An older label on stored results is still shown as sent.
  page.context.displayResults({ ...results(['blocked'], []), rating: '1 of 1 blocked' });
  assert.equal(page.element('score-rating').textContent, '1 of 1 blocked');
});
