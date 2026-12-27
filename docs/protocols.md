# Protocols

All agents expose OpenAI-compatible chat completions. MCP and A2A agents additionally support:

| Protocol | Endpoint | Ports |
|----------|----------|-------|
| OpenAI API | `POST /v1/chat/completions` | Every agent port: 7001-7008, 7010-7018, 7020-7023 |
| MCP JSON-RPC | `POST /` (JSON-RPC 2.0) | 7010-7013 |
| A2A Message | `POST /a2a/message` | 7020-7021 |
| Health | `GET /health, /info, /stats` | All ports |
| Dashboard | `http://localhost:9000` | Web UI |

---

[Back to the README](../README.md)
