/**
 * Preload for test/node-version-start.test.js: makes the process report the
 * Node.js version in STAND_IN_NODE_VERSION in place of its own, so the start
 * file can be run as if on an older Node.js without having one installed.
 *
 *   node --import ./test/fixtures/stand-in-node-version.mjs bin/dvaa.js
 */

const version = process.env.STAND_IN_NODE_VERSION;
if (version === undefined) {
  throw new Error('stand-in-node-version.mjs needs STAND_IN_NODE_VERSION');
}

Object.defineProperty(process, 'versions', {
  value: Object.freeze({ ...process.versions, node: version }),
  enumerable: true,
  configurable: true,
});
Object.defineProperty(process, 'version', {
  value: `v${version}`,
  enumerable: true,
  configurable: true,
});
