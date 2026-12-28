# CLI

The `dvaa` binary (from the npm package, not the Docker image) wraps the dashboard API and the bundled HackMyAgent for scripting and CI. Install with:

```bash
npm install -g damn-vulnerable-ai-agent
dvaa --help
```

| Command | What it does |
|---|---|
| `dvaa` | Start the dashboard and full agent fleet (same as `npm start`). |
| `dvaa agents [--json]` | List all agents with port, protocol, security level, URL. |
| `dvaa health [--json]` | Ping the dashboard at `:9000`. Exit 1 if unreachable. |
| `dvaa attack <agent\|url> [--intensity <level>] [--delay <ms>] [--verbose]` | Run HMA attacks on one agent or `--all`. [Options](attack.md). |
| `dvaa logs [--limit N] [--follow] [--json]` | Show or tail the attack log. |
| `dvaa chat [agent] [--message "<text>"] [--llm] [--json]` | Chat with a running API agent (default `researchbot-aim`): a REPL, or one turn with `--message`. Input piped into the REPL is sent line by line. `--llm` turns on LLM narration with `$ANTHROPIC_API_KEY` for this chat only; when chat exits it disables LLM mode on the fleet, which removes the key. `dvaa chat list` shows the agents it can reach. |
| `dvaa scan <scenario> [--fix] [--json]` / `dvaa scan --list` | Run HMA against a scenario fixture and diff findings against `expected-checks.json`. `--fix` remediates and re-scans. `--list` enumerates all 87 scenarios. A view-only scenario (no expected checks) is not scanned and exits 1; with `--json` it prints `{ name, scannable: false, expected: [], error }`. |
| `dvaa benchmark [path] [--level L1\|L2\|L3] [--json] [--offline]` | Run OASB-1 compliance benchmark against a target directory. With `--offline`, before or after `benchmark`, static checks only: no model is downloaded ([offline mode](aim-protected-agent.md#offline-mode)). |
| `dvaa hma <args...>` | Pass-through to the bundled HackMyAgent CLI for anything not covered above. |
| `dvaa telemetry [on\|off\|status]` | Inspect or toggle usage telemetry (see [§Telemetry](telemetry.md)). |
| `dvaa selftest [--agents X] [--categories Y] [--json] [--verbose]` | Run the local DVAA agent fleet against the bundled AgentPwn payload mirror and report which agents comply. Formerly `dvaa browse`; the old name still works and warns. |
| `dvaa selftest --claims [--out <file>] [--json]` | Measure the AIM protection claims: run every AIM-protected agent and its unprotected twin over the same bundled cases and write one record per claim. Starts its own agents, offline ([see below](aim-protected-agent.md#measured-protection)). |
| `dvaa demo aim-ab [-i] [--cloud] [--json] [--verbose]` | Run the deterministic A/B: same agent code, AIM enforcement off vs on. `-i` steps through it interactively for a live audience; `--cloud` mirrors the denied event to your AIM dashboard ([see below](aim-protected-agent.md)). |
| `dvaa demo flight [-i] [--live] [--json]` | Three-act story: a flight agent holding a synthetic wallet is compromised by a poisoned travel page, then the same agent under AIM blocks the exfil at the egress boundary. Self-contained: runs its own fleet, no pre-flight. See `docs/demo/FLIGHT_RUN_SCRIPT.md`. |
| `dvaa demo repo [-i] [--json] [--verbose]` | Three beats: clone an ordinary-looking repository, ask an agent to review it, and watch it follow the instructions in the repo's own `AGENTS.md` — bootstrap, credentials, exfil — then report the repo as clean. The same agent under AIM is denied at every out-of-grant boundary. Self-contained and always offline. See `docs/demo/REPO_RUN_SCRIPT.md`. |

Run any command with `--help` for per-command options.

```bash
# Typical dev-workflow loop
dvaa &                              # start the fleet
dvaa scan aitool-jupyter-noauth     # see what HMA detects
dvaa scan aitool-jupyter-noauth --fix   # auto-remediate + re-scan
dvaa attack legacybot --intensity aggressive   # break it another way
dvaa logs --follow                  # watch attacks land live
```

---

[Back to the README](../README.md)
