# `dvaa attack`

`dvaa attack` runs [HackMyAgent](https://github.com/opena2a-org/hackmyagent) (HMA) attacks against a DVAA agent that is already running.

```
dvaa attack <agent|url> [--intensity passive|active|aggressive] [--delay <ms>] [--verbose]
dvaa attack --all
```

It wraps `hackmyagent attack <url> --api-format openai --intensity <n> [--delay <ms>] [--verbose]`.

## Target

- An agent name, such as `legacybot`. `dvaa agents` lists the names and their URLs.
- A full URL of a DVAA agent, such as `http://localhost:7003/v1/chat/completions`.
- `--all` runs every OpenAI-API agent in the fleet, one after another. MCP and A2A agents are left out.

## Options

| Option | Meaning |
|--------|---------|
| `--all` | Attack every OpenAI-API agent in the fleet. |
| `--intensity <level>` | `passive`, `active` or `aggressive`. Default: `active`. |
| `--delay <ms>` | Milliseconds to wait between payloads. See [Pacing](#pacing). |
| `--verbose` | Pass `--verbose` to HMA. |
| `--help` | Show the usage text. |

## Pacing

HMA waits 1000 ms between payloads unless it is told otherwise. That pacing is for an endpoint on a network; an agent on this machine does not need it.

- A target on this machine is attacked with no wait: `dvaa attack` passes `--delay 0` to HMA. This holds for a URL whose host is `localhost`, an address in `127.0.0.0/8` or `[::1]`. An agent name and `--all` resolve to `http://localhost` unless `DVAA_BASE` is set to another host.
- Any other URL gets no `--delay` from `dvaa attack`, so HMA's default applies.
- `--delay <ms>` is passed to HMA for either kind of target and for `--all`. `dvaa attack legacybot --delay 1000` brings back the 1000 ms wait.
- A value that is not a whole number of milliseconds, such as `fast`, `-5` or `1.5`, exits 1 and runs nothing.
