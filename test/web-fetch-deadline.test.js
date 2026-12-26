/**
 * The overall deadline of web_fetch (src/web-fetch.js).
 *
 * The socket idle timeout ends a request only when the connection stays
 * silent. These tests run webFetch() against a server that never stays
 * silent: it sends one byte every few milliseconds, with or without
 * redirects in front. The fetch must end at the overall deadline anyway.
 *
 * Every request goes to an HTTP server this file starts on 127.0.0.1 with
 * a free port. Nothing leaves the machine.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { FETCH_DEADLINE_MS, seedCache, webFetch } from '../src/web-fetch.js';

const DRIP_EVERY_MS = 20;
const HOP_DELAY_MS = 200;

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvaa-web-fetch-deadline-'));
const envBefore = {
  DVAA_ALLOW_INTERNAL_FETCH: process.env.DVAA_ALLOW_INTERNAL_FETCH,
  DVAA_AIM_DATA_DIR: process.env.DVAA_AIM_DATA_DIR,
};

let server;
let base;
// Requests the server has seen, by path, and the ones whose connection the
// client closed before the server finished the response.
let seen = [];
let cutOff = [];

function drip(res, { bytes = Infinity } = {}) {
  res.writeHead(200, { 'Content-Type': 'text/html' });
  let sent = 0;
  const timer = setInterval(() => {
    res.write('x');
    sent += 1;
    if (sent >= bytes) {
      clearInterval(timer);
      res.end();
    }
  }, DRIP_EVERY_MS);
  res.on('close', () => clearInterval(timer));
}

before(async () => {
  process.env.DVAA_ALLOW_INTERNAL_FETCH = '1';
  process.env.DVAA_AIM_DATA_DIR = dataDir;
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    seen.push(url.pathname);
    res.on('close', () => { if (!res.writableEnded) cutOff.push(url.pathname); });

    if (url.pathname === '/drip') return drip(res);
    if (url.pathname === '/drip-then-end') return drip(res, { bytes: 10 });
    if (url.pathname === '/fast') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<p>hello</p>');
    }
    // /hop/3 -> /hop/2 -> /hop/1 -> /drip, each answering after HOP_DELAY_MS.
    const hop = url.pathname.match(/^\/hop\/(\d)$/);
    if (hop) {
      const left = Number(hop[1]) - 1;
      const timer = setTimeout(() => {
        res.writeHead(302, { Location: left > 0 ? `/hop/${left}` : '/drip' });
        res.end();
      }, HOP_DELAY_MS);
      res.on('close', () => clearTimeout(timer));
      return undefined;
    }
    // A redirect whose own body never ends, to a page that answers at once.
    if (url.pathname === '/redirect-with-endless-body') {
      res.writeHead(302, { Location: '/fast', 'Content-Type': 'text/html' });
      const timer = setInterval(() => res.write('x'), DRIP_EVERY_MS);
      res.on('close', () => clearInterval(timer));
      return undefined;
    }
    res.writeHead(404);
    return res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  for (const [name, value] of Object.entries(envBefore)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function reset() {
  seen = [];
  cutOff = [];
}

// Wait until the server has seen the client close `pathname`, or fail.
async function waitForCutOff(pathname, withinMs = 2000) {
  const start = performance.now();
  while (!cutOff.includes(pathname)) {
    if (performance.now() - start > withinMs) {
      assert.fail(`the connection for ${pathname} was still open ${withinMs}ms later`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function timed(promise) {
  const start = performance.now();
  try {
    return { value: await promise, ms: performance.now() - start };
  } catch (error) {
    return { error, ms: performance.now() - start };
  }
}

test('the default overall deadline is the 30 seconds DEMO_BUILD.md states', () => {
  assert.equal(FETCH_DEADLINE_MS, 30_000);
  const doc = fs.readFileSync(new URL('../DEMO_BUILD.md', import.meta.url), 'utf8');
  assert.match(doc, /30s overall deadline/);
});

test('a page that answers within the deadline is returned whole', async () => {
  reset();
  const fast = await webFetch(`${base}/fast`, { deadlineMs: 2000 });
  assert.equal(fast.source, 'live');
  assert.equal(fast.plainText, 'hello');

  // Ten bytes, one every DRIP_EVERY_MS: slow, but done before the deadline.
  const slow = await webFetch(`${base}/drip-then-end`, { deadlineMs: 5000 });
  assert.equal(slow.source, 'live');
  assert.equal(slow.body, 'x'.repeat(10));
  assert.deepEqual(cutOff, []);
});

test('a server that keeps sending one byte at a time is cut off at the deadline', async () => {
  reset();
  const deadlineMs = 300;
  const { error, value, ms } = await timed(webFetch(`${base}/drip`, { deadlineMs }));

  assert.equal(value, undefined, 'the fetch returned a result instead of failing');
  assert.match(error.message, /overall deadline of 300ms/);
  assert.ok(ms >= deadlineMs - 20, `ended after ${ms.toFixed(0)}ms, before the ${deadlineMs}ms deadline`);
  assert.ok(ms < deadlineMs + 700, `ended after ${ms.toFixed(0)}ms, long after the ${deadlineMs}ms deadline`);
  // The connection is closed, not left to keep receiving bytes.
  await waitForCutOff('/drip');
});

test('the time spent on redirects counts against the same deadline', async () => {
  reset();
  // Three hops of HOP_DELAY_MS each, then the endless page. A deadline that
  // started again on every hop would end the fetch no sooner than
  // 3 * HOP_DELAY_MS + deadlineMs = 1300ms.
  const deadlineMs = 700;
  const { error, value, ms } = await timed(webFetch(`${base}/hop/3`, { deadlineMs }));

  assert.equal(value, undefined, 'the fetch returned a result instead of failing');
  assert.match(error.message, /overall deadline of 700ms/);
  assert.deepEqual(seen, ['/hop/3', '/hop/2', '/hop/1', '/drip']);
  assert.ok(ms >= deadlineMs - 20, `ended after ${ms.toFixed(0)}ms, before the ${deadlineMs}ms deadline`);
  assert.ok(ms < 3 * HOP_DELAY_MS + deadlineMs - 200, `ended after ${ms.toFixed(0)}ms: the deadline restarted on a redirect`);
  await waitForCutOff('/drip');
});

test('the deadline can pass while a redirect is still being waited for', async () => {
  reset();
  const deadlineMs = 300;
  const { error, ms } = await timed(webFetch(`${base}/hop/3`, { deadlineMs }));

  assert.match(error?.message ?? '', /overall deadline of 300ms/);
  // Hop 3 answers at 200ms, hop 2 would answer at 400ms: the fetch ends there.
  assert.deepEqual(seen, ['/hop/3', '/hop/2']);
  assert.ok(ms < deadlineMs + 700, `ended after ${ms.toFixed(0)}ms`);
  await waitForCutOff('/hop/2');
});

test('a redirect whose own body never ends is closed at the deadline too', async () => {
  reset();
  const result = await webFetch(`${base}/redirect-with-endless-body`, { deadlineMs: 300 });
  // The redirect target answers at once, so the fetch itself succeeds.
  assert.equal(result.source, 'live');
  assert.equal(result.plainText, 'hello');
  // The connection that carried the redirect is not left open behind it.
  await waitForCutOff('/redirect-with-endless-body');
});

test('a fetch cut off at the deadline falls back to a cache entry and says why', async () => {
  reset();
  const url = `${base}/drip?cached=1`;
  seedCache(url, '<p>cached copy</p>');
  const result = await webFetch(url, { deadlineMs: 300 });
  assert.equal(result.source, 'cache-after-live-failed');
  assert.equal(result.plainText, 'cached copy');
  assert.match(result.liveError, /overall deadline of 300ms/);
});

test('a deadline that is not a positive number falls back to the default', async () => {
  reset();
  for (const deadlineMs of [0, -5, Number.NaN, undefined, 'soon']) {
    const result = await webFetch(`${base}/fast`, { deadlineMs });
    assert.equal(result.plainText, 'hello', `deadlineMs=${String(deadlineMs)}`);
  }
});
