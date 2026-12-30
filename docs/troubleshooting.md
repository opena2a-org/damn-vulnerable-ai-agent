# Troubleshooting

**Port 7001 (or similar) already in use.** Something else on your machine is bound to that port. First stop the conflicting service. That's the simplest fix. If you can't stop it, use `HOST_PORT_OFFSET` to shift every port by a fixed amount:

```bash
# Remap host ports 7001-7023 → 7501-7523. Container-internal ports stay unchanged.
docker run -d -e HOST_PORT_OFFSET=500 \
  -p 127.0.0.1:9000:9000 \
  -p 127.0.0.1:7501-7523:7001-7023 \
  opena2a/dvaa:0.10.0
```

`HOST_PORT_OFFSET` only affects what the dashboard **displays** (e.g. test commands, agent URLs). The container still binds internally to its agent ports (`7001-7023` on 0.10.0). You are responsible for the matching `-p` mappings. A naive `-p 127.0.0.1:8001:7001` without the env var means the dashboard will keep telling users to hit `7001` when the agent is actually on `8001`.

**Dashboard shows stale data after upgrade.** Hard-reload (Cmd+Shift+R / Ctrl+Shift+R). The frontend is cached aggressively.

---

[Back to the README](../README.md)
