# Network exposure

**Network exposure.** The agents and the dashboard listen on `127.0.0.1` by default, so other machines cannot connect to them. The Docker image listens on `0.0.0.0` inside the container, and the `docker run` and Compose examples here publish its ports on `127.0.0.1`. To expose DVAA to a lab network on purpose, start it with `DVAA_HOST=0.0.0.0 npm start`, or publish the container's ports with `-p 0.0.0.0:9000:9000` (and the same for the agent ports). Anything that can reach those ports can drive the agents and extract their planted secrets.

---

[Back to the README](../README.md)
