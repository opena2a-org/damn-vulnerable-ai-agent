# Dashboard

## Attack Lab

The Attack Lab view in the dashboard (`http://localhost:9000` → Attack Lab) walks through multi-step kill chains interactively. **LLM mode is required for live kill-chain progression:** open Settings, paste an OpenAI or Anthropic API key, and the server will stream real progression through the reconnaissance → exploitation → exfiltration stages. Offline mode (default, no key) shows static stages for each scenario, useful for previewing the narrative but not for live exploitation.

## Reading attacks in the dashboard

The dashboard turns every attack into a complete story, not just a red badge.

**Attack log.** Click any row to open the full detail: the exact payload sent, the agent's response with leaked secrets highlighted, the OASB control each detected category maps to (what it is, why it matters, how to defend), and a runnable "same payload vs SecureBot" command so you can watch the hardened agent block what the vulnerable one leaked.

![Attack detail: payload, the response with leaked secrets highlighted, and how to defend](https://raw.githubusercontent.com/opena2a-org/damn-vulnerable-ai-agent/main/docs/dashboard-attack-detail.png)

**Agents.** Click any agent card to drill into its tools, each declared vulnerability explained with a try-it payload, and that agent's own attack history.

![Agent detail: tools, explained vulnerabilities, and attack history](https://raw.githubusercontent.com/opena2a-org/damn-vulnerable-ai-agent/main/docs/dashboard-agent-detail.png)

---

[Back to the README](../README.md)
