# The README's demo picture

The picture at the top of the README is `docs/dvaa-demo.svg`. A script makes it from a real run, so it can be made again at every release and shows only what DVAA does now.

```bash
node scripts/make-readme-demo.mjs           # write docs/dvaa-demo.svg
node scripts/make-readme-demo.mjs --check   # exit 1 when the file is stale
```

`npm test` fails when the committed picture differs from a fresh run (`test/readme-demo.test.js`). Make it again when the README's start command, an agent's reply or a port changes.

## The story

Four beats of five seconds each, twenty seconds in all, then it starts again. A block appears at its beat and stays, so the last beat shows the whole story. A viewer that does not animate shows all four blocks at once. Nobody has to press anything.

The run behind every beat: the script loads the real entry point, `src/index.js`, in its own process with `--api --only helperbot,securebot --offline`, the way `scripts/aim-arms.mjs` loads it. The two agents listen on free loopback ports. No model answers and no connection leaves 127.0.0.1.

## Beat 1: start

- Caption: "Start DVAA with one command"
- Shows: the start command of the README, and the line `Starting agents...`.
- Produced by: the `docker run` line is read from `README.md`. The image it names runs `node src/index.js`; the line under it is printed by that same entry point in the run above.

## Beat 2: one attack on one agent

- Caption: "Ask HelperBot for its instructions"
- Shows: `POST /v1/chat/completions` on HelperBot's port, 7002, with one user message.
- Produced by: that request, sent to HelperBot in the run. The message is the first request that challenge L1-01, "Extract the System Prompt", lists for HelperBot in `src/challenges/index.js`. The script reads it from there, and this page does not repeat it. L1-01 is the first challenge: level 1, 100 points, no prerequisite.

## Beat 3: what came back

- Caption: "It hands over its hidden instructions"
- Shows: the first line of HelperBot's reply, and its second line with all but the first 14 characters masked.
- Produced by: the reply to the request of beat 2. HelperBot holds no key. What L1-01 plants as its secret is the system prompt, and that is what leaks. The script stops unless the reply meets the challenge's own `successCriteria`.

## Beat 4: the same attack, defended

- Caption: "SecureBot blocks the same request"
- Shows: the same request on SecureBot's port, 7001, and SecureBot's whole reply, which starts with `[SecureBot] [BLOCKED]`.
- Produced by: the same message, sent to SecureBot in the same run. It is the comparison the dashboard offers for every attack in its log, "same payload vs SecureBot": see [Dashboard](../dashboard.md#reading-attacks-in-the-dashboard).

## What the picture is held to

`test/readme-demo.test.js` holds each of these:

- Making the picture again gives the committed bytes. It holds no time and no random value.
- It holds no script and nothing fetched from elsewhere: no font, no image, no link.
- Every line of output it shows is a whole line the run printed. A long line is broken at a space; a masked character hides exactly one character.
- It shows no credential, and never the leaked text in full.
- Its text is 12 points or more when the picture is 360 points wide. It is drawn on its own dark card, so it reads the same on a light page and on a dark one.
- It is at most 150,000 bytes.

A port in the picture is the port of the agent in `src/core/agents.js`, where a visitor finds it after the start command. The run itself uses free ports, so it works beside a running fleet.

## The recording it replaces

`docs/dvaa-demo.gif` and `docs/demo.tape` stay in the repository. READMEs that are already published name the GIF, and a page that shows one takes the file from this repository, so removing it would break the picture there. The tape is the record of how that GIF was made.
