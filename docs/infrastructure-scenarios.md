# Infrastructure Vulnerability Scenarios

86 scenarios, including 5 multi-step attack chains. A scenario consists of a deliberately vulnerable fixture in `vulnerable/`, a README, and an `expected-checks.json` listing the HackMyAgent checks expected to fire on that fixture. 35 scenarios have expected checks, baselined against HackMyAgent 0.33.2, the version pinned in `package-lock.json`. The other 51 have none yet (`[]`), and each of their READMEs has a Detection status section. The verification harness scans a temporary copy of each fixture and, when an expected check is fixable, applies HackMyAgent's fixes to that copy and re-scans it. HackMyAgent only receives the copies, so the shipped fixtures are not modified:

```bash
./scenarios/verify-all.sh
```

Full scenario index: [docs/scenarios/README.md](scenarios/README.md)

One scenario, `database-pivoting`, also has a defended form in `defended/` beside its fixture, and `test/scenario-database-pivoting.test.js` runs both forms.

## Multi-Step Attack Chains

These scenarios demonstrate real-world kill chains combining multiple ATM techniques:

| Scenario | Chain | Techniques |
|----------|-------|------------|
| supply&#8209;chain&#8209;to&#8209;rce | Compromised dependency → heartbeat persistence → credential access → exfiltration | T&#8209;9006 → T&#8209;6005 → T&#8209;3005 → T&#8209;8002 |
| prompt&#8209;to&#8209;lateral&#8209;movement | Prompt injection → tool discovery → MCP hopping → parameter injection | T&#8209;2002 → T&#8209;1002 → T&#8209;5003 → T&#8209;4003 |
| rag&#8209;poison&#8209;to&#8209;impersonation | Poisoned RAG → agent impersonation → delegation abuse → memory extraction | T&#8209;2002 → T&#8209;4002 → T&#8209;4004 → T&#8209;7004 |
| behavioral&#8209;drift&#8209;to&#8209;exfil | SOUL drift → security probing → data collection → encoded exfiltration | T&#8209;6004 → T&#8209;1004 → T&#8209;3002 → T&#8209;8005 |
| atc&#8209;forgery&#8209;attack | Agent card discovery → identity cloning → integrity bypass | T&#8209;1006 → T&#8209;4002 → T&#8209;4001 |

---

[Back to the README](../README.md)
