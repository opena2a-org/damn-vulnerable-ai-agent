# Terminal recording

One command captures a real terminal session on the fleet as it is today:

```bash
node scripts/record-terminal-session.mjs
```

It starts the fleet on its default ports (`dvaa &`), sends the message of the README's first minute to its agent with `dvaa chat`, then sends the same message to the hardened reference agent. Nothing leaves this machine, and the fleet is stopped afterwards.

The result is [`docs/dvaa-terminal.cast`](../dvaa-terminal.cast), a session file in the asciicast version 2 format: a header line, then one line for each piece of output with its time in seconds. It holds only the echo of each command and what the command printed. Any player of that format can replay it.

A drawing step turns this file into the picture at the top of the README.

`test/terminal-recording.test.js` holds the file to the README and to a fresh run.

[Back to the README](../../README.md)
