# opencode-real-time-tps

[![CI](https://github.com/igorovh/opencode-real-time-tps/actions/workflows/ci.yml/badge.svg)](https://github.com/igorovh/opencode-real-time-tps/actions/workflows/ci.yml)
[![OpenCode V2](https://img.shields.io/badge/OpenCode-V2%202.2.5%2B-blue)](https://opencode.ai)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

A plugin for the [OpenCode](https://opencode.ai) TUI (v2) that shows how fast the current model writes, as an average
in tokens per second in the prompt footer. It updates while the model streams and stays there when the session is idle.

> Supports OpenCode V2 2.2.5 or newer. V1 is not supported.

<p align="center">
  <img src="docs/demo.gif" alt="The average appears in the prompt footer with the first answer, stays between prompts and changes a little during the second answer" width="960">
</p>

The demo shows the average appearing with the first answer, staying in the footer between prompts, and moving while
the second answer streams. The number under each answer is OpenCode's own `tok/s` for that turn.

## Features

- **A steady number.** `avg 48 tok/s` is the average over the last 30 minutes of work, so one slow or fast answer does
  not make it jump.
- **Always visible.** It stays between steps and while the session is idle, and it is still there after a restart.
- **Live.** The answer being written counts too, as an estimate until OpenCode reports its real token usage.
- **Per model.** Each model has its own average, shared by all your sessions and subagents. Switch the model and the
  number switches with it.
- **The same measure as OpenCode.** It counts output and reasoning tokens from the first token to the end of the
  response. Waiting for the first token and running tools do not slow it down.
- **Local only.** The plugin makes no network requests and sends nothing to the model.

## Requirements

- OpenCode V2 2.2.5 or newer. Before 2.3, OpenCode does not report when the first token arrived, so the wait for it
  counts and the average is lower.

## Install

Install a release from GitHub with the OpenCode CLI. Pin the tag: a pinned install is cached and OpenCode can tell
when a newer release exists.

```sh
opencode plugin add github:igorovh/opencode-real-time-tps#v0.0.1
```

The plugin only has a TUI part, so this adds it to the `plugins` array in `~/.config/opencode/cli.json`. You can also
add the entry yourself:

```jsonc
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": ["github:igorovh/opencode-real-time-tps#v0.0.1"]
}
```

The number appears with the first answer of a model. To remove the plugin:

```sh
opencode plugin remove github:igorovh/opencode-real-time-tps#v0.0.1
```

## Options

Options go on the plugin entry in `cli.json`:

```jsonc
{
  "plugins": [
    {
      "package": "github:igorovh/opencode-real-time-tps#v0.0.1",
      "options": { "windowMs": 600000 }
    }
  ]
}
```

| Option | Default | Description |
|---|---|---|
| `windowMs` | `1800000` (30 min) | How far back the average goes, in ms (`1000` to `86400000`) |
| `charsPerToken` | `4` | Characters per token for the live estimate, until the plugin has learned it for the model (`1` to `10`) |
| `calibrate` | `true` | Learn characters per token from finished steps, per model |

OpenCode's own `tok/s` under each answer is a separate setting, `session.tps` in `cli.json`.

## How it works

- For every finished step the plugin saves the real `output + reasoning` tokens and the time from the first token to
  the end of the response. The average is all tokens divided by all time, so long answers weigh more than short ones.
- The window ends at the model's latest step, not at the current time. After a break you see the last average instead
  of nothing.
- Providers report token usage only when a step ends. Until then the plugin estimates tokens from the streamed
  characters, with a ratio it learns per model. When the step ends, the real numbers replace the estimate.
- Some models reason without streaming it. A silence longer than a second does not lower the live estimate; the real
  time and tokens count once the step ends.
- A response that arrives in one piece (in under 100 ms) is skipped, because it has no measurable speed.
- The averages are saved with OpenCode's plugin storage in
  `~/.local/state/opencode/<channel>/tui/plugin.real-time-tps.averages.json`. Open TUI windows share them.

The plugin ships compiled JavaScript in `dist/`, because OpenCode compiles Solid JSX only for plugins outside
`node_modules` ([anomalyco/opencode#39986](https://github.com/anomalyco/opencode/issues/39986)). `dist/` imports only
the modules OpenCode shares with plugins (`@opencode/plugin`, `@opentui/core`, `@opentui/solid`, `solid-js`).

## Development

Requires [Bun](https://bun.sh).

```sh
git clone https://github.com/igorovh/opencode-real-time-tps.git
cd opencode-real-time-tps
bun install
bun run typecheck
bun test
```

The sources are in `src/`, but OpenCode loads `dist/`. Run `bun run compile` after a change and commit `dist/` with
the sources; CI fails when they differ.

To record the real OpenCode TUI, run `bun run record` ([opencode-tui-recorder](https://github.com/igorovh/opencode-tui-recorder),
set up in `recorder.config.ts`). It needs `opencode` (V2), `ttyd` and `ffmpeg` on `PATH` (or `OPENCODE_BIN` and
`TTYD_BIN`) and Playwright's Chromium. It starts its own server in a temporary home and sends the prompts to
OpenCode's free default model. The README demo is recorded with:

```sh
bun run record --out docs/demo.gif --steps docs/demo.steps
```

To run your checkout instead of the published plugin, put its path in `plugins` in `cli.json` and keep the compiler
running:

```jsonc
{
  "plugins": ["/path/to/opencode-real-time-tps"]
}
```

```sh
bun run compile --watch
```

## License

[MIT](LICENSE)
