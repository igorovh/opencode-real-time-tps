# Agent notes

## Checks

- Run `bun run typecheck`, `bun run compile` and `bun test` before you push. CI fails when `dist/` does not match
  `src/`, so commit the rebuilt `dist/` with every source change.

## Measuring speed

- Keep the formula equal to OpenCode's own `tok/s`: `output + reasoning` tokens over `streamed - firstToken`, or
  `streamed - started` when there is no `session.step.first-token` event. Compare both numbers in a recording.
- Use the event's `created` and `started` times, never `Date.now()`: `session.step.started` can arrive with the first
  output, and `session.step.ended` waits for tools.
- OpenCode 2.5.1 declares `session.tool.input.delta` but never sends it. Tool input is counted from
  `session.tool.input.ended`.
- Save through a mutation of the stored draft, because every open TUI window writes the same file.

## Demo recordings

- `bun run record --out demo.gif --steps docs/demo.steps` records the real OpenCode TUI with this checkout's plugin,
  through [opencode-tui-recorder](https://github.com/igorovh/opencode-tui-recorder) and `recorder.config.ts`. It needs
  `opencode` (V2), `ttyd` and `ffmpeg` on `PATH` (or `OPENCODE_BIN` and `TTYD_BIN`) and Playwright's Chromium. Run it
  without steps to see the step list. An `--out` ending in `.png` saves a screenshot.
- Unlike the other plugins' recordings, this one sends real prompts to OpenCode's free default model, so it needs a
  network connection and the numbers differ every time.
- The `live` and `idle` steps fail the recording when the average is missing, so a recording doubles as a test.

## Pull requests

- PRs are squash-merged and the title becomes the changelog entry, so it must be a Conventional Commit such as
  `feat: show the average on the home screen` or `fix: keep the average after a rename`.

## Releases

- tagpr keeps a `chore: release vX.Y.Z` PR open; merging it tags the release and publishes the GitHub release.
- Do not bump the version, create a tag, or merge the release PR until the user has confirmed the change works in
  their OpenCode.
