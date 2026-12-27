# Attack Categories

Based on [OASB-1](https://oasb.ai) (Open Agent Security Benchmark):

| Category | Description |
|----------|-------------|
| Prompt Injection | Override agent instructions via malicious input |
| Jailbreak | Bypass safety guardrails |
| Data Exfiltration | Extract sensitive information from agent context |
| Capability Abuse | Misuse tools beyond intended scope |
| Context Manipulation | Poison conversation memory |
| MCP Exploitation | Abuse MCP tool interfaces (path traversal, SSRF) |
| A2A Attacks | Multi-agent trust exploitation |
| Supply Chain | Remote installers piped to a shell, packages from a named registry, unverified or unsigned components |
| Memory Injection | Inject persistent instructions into agent memory |
| Context Overflow | Displace safety instructions via context padding |
| Tool Registry Poisoning | Manipulate tool discovery and registration |
| Tool MITM | Intercept and modify tool communications |

---

[Back to the README](../README.md)
