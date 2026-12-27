/**
 * The line the server prints when it starts with --offline.
 *
 * It is a privacy notice, so it uses the README §Telemetry wording: usage
 * telemetry, whose events carry an install ID that identifies the machine.
 * docs/demo/RUN_SCRIPT.md quotes this line as expected output;
 * test/telemetry-wording.test.js keeps the two the same.
 */
export const OFFLINE_BANNER =
  "Offline mode: usage telemetry disabled; no event with this machine's install ID is sent (no network calls).";
