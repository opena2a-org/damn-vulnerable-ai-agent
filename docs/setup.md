# Setup

The command that starts DVAA is in the [README](../README.md). The two notes below are about that command.

> This maps every port of the published image: the dashboard on `:9000` and its 21 agents on `7001-7023`, so the dashboard, `curl`, and HackMyAgent all work. The `127.0.0.1:` prefix publishes them to this machine only. The two newest agents, RepoBot (7022) and RepoBot-AIM (7023), are in the image from 0.10.0 on. Docker does not publish ports without `-p`, so a bare `docker run` reaches nothing. (Only want the dashboard? `-p 127.0.0.1:9000:9000` alone is enough; it drives the whole fleet through `:9000`.)

Official DVAA images on Docker Hub are published only as `opena2a/dvaa`, by this repository's [Docker Publish workflow](../.github/workflows/docker-publish.yml) on each `v*` tag.

## Alternative Setup

```bash
# Docker Compose (with simulated LLM backend, zero external dependencies)
git clone https://github.com/opena2a-org/damn-vulnerable-ai-agent.git
cd damn-vulnerable-ai-agent
docker compose up        # publishes every port on 127.0.0.1 only
open http://localhost:9000

# Node.js 24 or newer (without Docker)
git clone https://github.com/opena2a-org/damn-vulnerable-ai-agent.git
cd damn-vulnerable-ai-agent
npm install && npm start

# OpenA2A CLI (manages Docker lifecycle automatically)
opena2a train start    # Pull image, map ports, start DVAA
opena2a train stop     # Stop and clean up
```

Without Docker, DVAA needs Node.js 24 or newer; `node --version` shows the one you have. On an older one, `npx damn-vulnerable-ai-agent` and the `dvaa` command print one line that names the needed version and exit with code 1.

---

[Back to the README](../README.md)
