# From attack to defense

DVAA shows you how agents break. Each attack class maps to an OpenA2A control that stops it in your own agents. Every command below is real and runnable: break it here, then defend it for real.

| Attack you just ran | OpenA2A control | Get started |
|---------------------|-----------------|-------------|
| Prompt injection, jailbreak, context manipulation/overflow, MCP exploitation, tool poisoning/MITM | **[HackMyAgent](https://github.com/opena2a-org/hackmyagent)**: scan an agent setup and harden it | `npx hackmyagent secure` |
| Capability abuse, outbound data exfiltration, A2A trust abuse | **[AIM](https://github.com/opena2a-org/agent-identity-management)**: cryptographic identity + capability grants enforced at the tool-call boundary | `dvaa demo aim-ab` ([see below](aim-protected-agent.md)) |
| Credential and secret leaks | **[Secretless](https://github.com/opena2a-org/secretless-ai)**: keep secrets out of agent and LLM context | `npx secretless-ai init` |
| Browser-session agent takeover | **[BrowserGuard](https://github.com/opena2a-org/ai-browserguard)**: block agent takeover inside the browser | [Install from Chrome Web Store](https://chromewebstore.google.com/detail/ojphpdmabflmcjhglfogmkdgchkncikf) |

The [RAGBot-AIM A/B](aim-protected-agent.md) below is the shortest end-to-end proof: same agent code, the same injection landing on both, AIM denying the outbound action on the protected one.

---

[Back to the README](../README.md)
