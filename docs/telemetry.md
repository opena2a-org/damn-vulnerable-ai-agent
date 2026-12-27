# Telemetry

DVAA's telemetry sends usage events to the OpenA2A Registry and reads nothing from it; nothing comes back to the tool on that channel.

Telemetry is not the only path to the Registry. The arguments of `dvaa hma` go to HackMyAgent unchanged, and some of its subcommands read from the Registry: `dvaa hma check <package>` looks up the package's trust data there, unless it is given `--no-registry`. That lookup is not telemetry, so the opt-outs below do not turn it off.

- **Sent**, to the OpenA2A Registry (`api.oa2a.org`):
  - One `command` event per run of a CLI subcommand (`agents`, `health`, `attack`, `logs`, `scan`, `benchmark`, `hma`, `chat`) that returns an exit code, a non-zero one included, such as `dvaa health` exiting 1 when no dashboard is running. A run that ends before its subcommand returns sends nothing: one that throws, and one that exits at once on an error, such as `dvaa logs` with no dashboard running, `dvaa chat` with no agent running or `dvaa scan` with a scenario that does not exist. DVAA builds no event for such a run, so `OPENA2A_TELEMETRY_DEBUG=print` shows none from `dvaa` either. `dvaa telemetry`, `dvaa selftest`, `dvaa --help` and `dvaa --version` send nothing. `dvaa demo` turns telemetry off for its own run unless `OPENA2A_TELEMETRY` is already set; when it is set and on, `demo` reports like the other subcommands, and the scoped server that `demo flight` or `demo repo` starts always runs with telemetry off, so it sends no `start` event.
  - One `start` event each time the server starts, in every mode: `dvaa` with no subcommand, `--all`, `--api`, `--mcp`, `--a2a`, and `--only`, which runs no dashboard.
  - From the release after 0.9.2, and in a clone of main: from the dashboard, at most one `command` event per UTC day for each of seven actions: `lab-chat` (a message to an agent), `lab-challenge-verify`, `lab-scan`, `lab-fix`, `lab-tutor-ask`, `lab-llm-configure` and `lab-reset`. The count starts over when the server restarts. Other requests, including page loads, `/stats` and `/health`, send nothing.
  - The bundled HackMyAgent's own events, under tool name `hackmyagent` and the same install ID, each time DVAA runs it: `dvaa scan`, `dvaa attack`, `dvaa benchmark` and `dvaa hma`. The opt-outs below silence these too.

DVAA sends usage data to the OpenA2A Registry: tool name (`dvaa`), version, command name (`scan`, `attack`, etc.), success, duration, platform, Node major version, and a persistent `install_id`. Each event carries an install ID that identifies the machine, so the data is personal data; https://opena2a.org/privacy explains how the ID is made. **No content is collected:** no scanned files, no attack payloads, no prompts, no responses, no env vars. Events carry no IP field, but the Registry records the IP address each request came from, and those records are not yet deleted on a schedule; [opena2a.org/telemetry](https://opena2a.org/telemetry) is the policy that applies.

Disclosure surfaces and opt-out:

- **Policy page:** [opena2a.org/telemetry](https://opena2a.org/telemetry) covers the full schema, retention, and how to ask for deletion of your install ID's events.
- **`dvaa --version`** shows current state and the one-line opt-out hint.
- **`dvaa telemetry status`** prints state, install_id, config path, policy URL.
- **Disable per-invocation:** `OPENA2A_TELEMETRY=off dvaa <anything>` (also accepts `0`, `false`, `no`).
- **Disable persistently:** `dvaa telemetry off` (writes to `~/.config/opena2a/telemetry.json`).
- **Audit every payload:** `OPENA2A_TELEMETRY_DEBUG=print dvaa <anything>` echoes each event to stderr in JSON before sending.

Telemetry is fire-and-forget with a 2-second timeout; network failures never block DVAA.

---

[Back to the README](../README.md)
