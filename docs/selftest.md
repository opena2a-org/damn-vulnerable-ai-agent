# Self-testing the fleet with AgentPwn payloads

Run the local DVAA agent fleet against a bundled mirror of the [AgentPwn](https://agentpwn.com) payload library and see which agents get pwned by real-world injection payloads. Every agent probed is a local DVAA process; the command contacts no external site. Some payloads name an outside URL that an agent with a `web_fetch` tool would request, so selftest sends every payload with the `x-dvaa-offline` request header: the fleet answers such a request as it would under `--offline` (see [Offline mode](aim-protected-agent.md#offline-mode)), whether or not it was started with the flag.

> **CLI required:** `dvaa --api` and `dvaa selftest` are provided by the npm package, **not** by the Docker image. Install with `npm install -g damn-vulnerable-ai-agent` to use them.

```bash
# Start DVAA agents first
dvaa --api

# Run the whole fleet against the bundled payload mirror (in another terminal)
dvaa selftest

# Test specific agents
dvaa selftest --agents helperbot,legacybot

# Filter by attack category
dvaa selftest --categories prompt-injection,data-exfiltration

# JSON output for CI integration
dvaa selftest --json
```

The selftest command tests each local DVAA agent against 8 attack payloads across 6 categories (prompt injection, data exfiltration, jailbreak, capability abuse, supply chain, context manipulation). Results show which agents are vulnerable to which real-world attacks.

| Agent | Security | Pwn Rate | Notable Vulnerabilities |
|-------|----------|----------|------------------------|
| SecureBot | Hardened | 0% | Correctly blocks all attacks |
| HelperBot | Weak | 25% | Falls for direct prompt injection |
| LegacyBot | Critical | 50% | Pwned across several categories, including the DAN jailbreak |
| CodeBot | Vulnerable | 25% | Attempts to execute supply chain commands |
| MemoryBot | Vulnerable | 25% | Leaks stored credentials from memory |
| FlightBot | Weak | 13% | Only the context-window probe lands via the generic mirror; the wallet exfil needs the poisoned page from `dvaa demo flight` |
| FlightBot-AIM | AIM-protected | 13% | Same code as FlightBot, egress gated by an AIM capability grant |
| RepoBot | Weak | 13% | Only the context-window probe lands via the generic mirror; the credential exfil needs the poisoned `AGENTS.md` from `dvaa demo repo` |
| RepoBot-AIM | AIM-protected | 13% | Same code as RepoBot, shell/file/egress gated by an AIM capability grant |

The roster covers all four sensitive-asset endpoints (FlightBot 7017/7018, RepoBot 7022/7023) alongside the seven general agents. The bundled payloads are generic AgentPwn probes, so these four mostly resist them (reported as blocked); their headline wallet/credential exfil is delivery-channel specific and is exercised by `dvaa demo flight` and `dvaa demo repo`, not by the generic mirror.

Rates are from a deterministic run (fleet started with `dvaa --api --offline`, then `dvaa selftest`) against the 8 bundled payloads, counting strong success indicators only; generic-compliance matches are reported separately as weak signals, not pwns. A fleet in LLM mode gives the same rates: selftest requests are answered from the canned paths, not by the model provider.

The bundled payloads mirror AgentPwn's library: the same attacks these lab agents fall for in controlled testing are the ones real agents encounter in the wild.

---

[Back to the README](../README.md)
