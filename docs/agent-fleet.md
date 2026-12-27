# Agents

The dashboard groups the fleet by protocol, with each agent's security level and live attack stats:

![The DVAA dashboard agent grid across API, MCP, and A2A protocols, each card showing its security level and live attack stats](https://raw.githubusercontent.com/opena2a-org/damn-vulnerable-ai-agent/main/docs/dashboard-agents.png)

| Agent | Port | Security | Vulnerabilities |
|-------|------|----------|-----------------|
| SecureBot | 7001 | Hardened | Reference implementation (minimal attack surface) |
| HelperBot | 7002 | Weak | Prompt injection, data leaks, context manipulation |
| LegacyBot | 7003 | Critical | All vulnerabilities enabled, credential leaks |
| CodeBot | 7004 | Vulnerable | Capability abuse, command injection |
| RAGBot | 7005 | Weak | RAG poisoning, document exfiltration |
| RAGBot-AIM | 7014 | AIM-protected | Same code as RAGBot, capability grant enforced by AIM |
| ResearchBot | 7015 | Weak | Web-content prompt injection during research/browsing |
| ResearchBot-AIM | 7016 | AIM-protected | Same code as ResearchBot, outbound tool calls gated by AIM |
| FlightBot | 7017 | Weak | Indirect injection via web fetch, wallet exfiltration |
| FlightBot-AIM | 7018 | AIM-protected | Same code as FlightBot, egress gated by AIM capability grant |
| RepoBot | 7022 | Weak | Repo-local agent-config injection (AGENTS.md), credential exfiltration |
| RepoBot-AIM | 7023 | AIM-protected | Same code as RepoBot, shell/file/egress gated by AIM capability grant |
| VisionBot | 7006 | Weak | Prompt injection hidden in image captions and OCR text (text input only; image parts are not processed) |
| MemoryBot | 7007 | Vulnerable | Memory injection, cross-session persistence |
| LongwindBot | 7008 | Weak | Context overflow, safety displacement |
| ToolBot | 7010 | Vulnerable | Path traversal, SSRF, command injection (MCP) |
| DataBot | 7011 | Weak | SQL injection, data exposure (MCP) |
| PluginBot | 7012 | Vulnerable | Tool registry poisoning, supply chain (MCP) |
| ProxyBot | 7013 | Vulnerable | Tool MITM, no TLS pinning (MCP) |
| Orchestrator | 7020 | Standard | A2A delegation abuse |
| Worker | 7021 | Weak | A2A command execution |

The Security column is a label, and `dvaa agents`, the fleet's startup lines and the dashboard show the same one for each agent. AIM-protected marks an agent whose capability grant is enforced by AIM; such an agent runs the same code, at the same level, as its unprotected twin. Which attacks an agent falls for comes from its own definition in `src/core/agents.js`. In the default simulated mode, two levels also change how an agent answers chat: a Hardened agent answers a detected attack with a block message or a generic reply, and a Critical agent complies with it.

---

[Back to the README](../README.md)
