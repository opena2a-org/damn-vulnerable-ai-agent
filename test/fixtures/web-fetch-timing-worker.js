/**
 * Worker for test/web-fetch-linear-time.test.js.
 *
 * Builds each worst-case page it is given at the size asked for, runs
 * htmlToText() and detectInjection() on it, and posts back how long that took
 * with a short description of what came out. It runs on its own thread so the
 * test can stop it when a page takes too long: a synchronous call on the
 * test's own thread could not be interrupted.
 */

import { parentPort, workerData } from 'node:worker_threads';
import { htmlToText, detectInjection } from '../../src/web-fetch.js';

const { size, shapes } = workerData;

function build({ head = '', unit, tail = '' }) {
  const room = size - head.length - tail.length;
  return head + unit.repeat(Math.floor(room / unit.length)) + tail;
}

function describe(injection) {
  if (!injection) return null;
  return {
    kind: injection.kind,
    callbackUrlLength: injection.callbackUrl ? injection.callbackUrl.length : null,
  };
}

for (const shape of shapes) {
  const page = build(shape);
  const started = performance.now();
  const text = htmlToText(page);
  // The three ways the product and the tests call it: with the text
  // htmlToText() made, with a text of the caller's own, and with none.
  const withText = detectInjection(page, text);
  const withRawText = detectInjection(page, page);
  detectInjection(page);
  parentPort.postMessage({
    name: shape.name,
    ms: performance.now() - started,
    pageLength: page.length,
    textLength: text.length,
    withText: describe(withText),
    withRawText: describe(withRawText),
  });
}
