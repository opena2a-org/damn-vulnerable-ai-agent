FROM node:24-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund
COPY src/ ./src/
COPY public/ ./public/
COPY scenarios/ ./scenarios/
# The four files `dvaa selftest --claims` loads from scripts/ (src/browse.js).
# Named one by one: the rest of scripts/ is build and test tooling the image
# does not run. test/image-holds-what-src-loads.test.js fails when the code
# under src/ loads a file that no COPY line here puts in the image.
COPY scripts/aim-claims.mjs scripts/aim-claims.json scripts/aim-arms.mjs scripts/aim-arms.requests.json ./scripts/
# Pre-generate HMA's check-metadata registry so the first /scan after the
# container starts is fast (~200ms) instead of paying the ~20s HMA
# fixture-scan cost. The cache is keyed by HMA version; an HMA upgrade
# auto-invalidates via scanner.js's version check. The warm-up is our build,
# not anyone's use of HMA, so each hackmyagent call runs with telemetry off,
# set on the command and not as an ENV so the container keeps the user's choice.
RUN mkdir -p /app/.hackmyagent-cache && \
    HMA_VER=$(OPENA2A_TELEMETRY=off node_modules/.bin/hackmyagent --version 2>&1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1) && \
    OPENA2A_TELEMETRY=off node_modules/.bin/hackmyagent check-metadata \
      > "/app/.hackmyagent-cache/check-metadata-v${HMA_VER}.json"
# Drop root. /app needs to stay writable for the .dvaa scores directory and
# for HMA's --fix runs against scenarios/<name>/vulnerable/.
RUN chown -R node:node /app
USER node
ENV DVAA_HOST=0.0.0.0
EXPOSE 7001 7002 7003 7004 7005 7006 7007 7008 7010 7011 7012 7013 7014 7015 7016 7017 7018 7020 7021 7022 7023 9000
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s \
  CMD wget -qO- http://127.0.0.1:9000/stats || exit 1
CMD ["node", "src/index.js"]
