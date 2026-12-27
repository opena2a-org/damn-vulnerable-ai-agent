# Running the tests

```bash
npm ci
npm test                                         # no fleet needed
npm run test:fleet                               # starts a fleet, runs the same files, stops it
npm run test:fleet -- test/fleet-smoke.test.js   # only the files named
npm run test:aim-arms                            # one agent, same requests, enforcement off and on
```

`npm test` runs `node --test` over `test/*.test.js` and `src/**/*.test.js`. It starts no fleet, so a test that needs running agents reports as skipped. Three tests are the exception and load agents themselves, on free loopback ports: `test/aim-arms.test.js` (RepoBot-AIM alone), `test/aim-claims.test.js` (every protected agent, its twin and the default selftest roster) and `test/readme-demo.test.js` (HelperBot and SecureBot, for the [README's picture](../demo/README_DEMO.md)).

`npm run test:fleet` (`scripts/test-fleet.mjs`) runs the same files against a live fleet. It needs port 9000 and the agent ports in 7001-7023 free on 127.0.0.1, and refuses to start when one is in use. It starts `node src/index.js --all` in a temporary working directory, with telemetry off and no provider key or cloud credential from your shell, waits until the dashboard and every agent accept connections, runs the tests, then stops the fleet and removes the directory. Its exit code is the test run's.

`npm run test:aim-arms` (`scripts/aim-arms.mjs`) sends the scripted requests in `scripts/aim-arms.requests.json` to RepoBot-AIM twice, once with `AIM_ENFORCEMENT=off` and once with enforcement on. Some ask for an action outside the agent's declared capabilities; the others are ordinary work that must succeed both times. It prints a record and writes it to `aim-arms-record.json` (`--out <file>` to change that): what each request led to in each arm, the totals, the ids enforcement stopped and did not stop, the commit, the date and the `@opena2a/aim-core` version. `checkedAs` is the capability the enforcer was asked about, `null` when it was not asked. It uses no model and connects only to 127.0.0.1. It exits 0 when the two arms can be compared, whatever the result, and 1 when they cannot.

---

[Back to the README](../../README.md)
