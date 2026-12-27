/**
 * The line the server prints when it starts with --offline.
 *
 * It is a privacy notice, so it uses the README §Telemetry wording: usage
 * telemetry, whose events carry an install ID that identifies the machine.
 * docs/demo/RUN_SCRIPT.md quotes this line as expected output;
 * test/telemetry-wording.test.js keeps the two the same.
 *
 * The server prints it after offlineStartupText() (src/offline.js), which
 * ends "Loopback connections still work." The line therefore speaks of
 * telemetry only and makes no claim about the network: loopback calls, such
 * as the demo canary, are still made with --offline.
 */
export const OFFLINE_BANNER =
  "Offline mode: usage telemetry disabled; no event with this machine's install ID is sent.";
