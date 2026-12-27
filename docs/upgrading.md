# Upgrading from v0.7.x

> **v0.8.0 breaking change:** agent ports moved from `3000`-base to `7000`-base to avoid the common `3000` collision with Next.js/React dev servers. Dashboard stays on `9000`. See [Upgrading from v0.7.x](#upgrading-from-v07x).

- **Ports moved `3000` → `7000`.** Update any hardcoded URLs, HMA scan targets, CI scripts, or docker-compose overrides: `3001` → `7001`, `3010` → `7010`, `3020` → `7020`, etc. Dashboard is still `9000`.
- **`PORT_API_BASE`, `PORT_MCP_BASE`, `PORT_A2A_BASE` removed.** These were documented but never actually read by the server. If you need custom host-side port mapping, use `HOST_PORT_OFFSET` (see [Troubleshooting](troubleshooting.md)).

---

[Back to the README](../README.md)
