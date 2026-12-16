// How `bun run record` and `bun run tui` set up the real OpenCode TUI with this plugin (opencode-tui-recorder).
import { defineRecorder, type StepContext } from "opencode-tui-recorder"

/** Waits up to 60 s, because a free model can be slow to answer. */
async function until(ctx: StepContext, failure: string, holds: (screen: string) => boolean) {
  for (const end = Date.now() + 60_000; Date.now() < end; await ctx.sleep(100)) {
    if (holds((await ctx.screen()).join("\n"))) return
  }
  ctx.fail(failure)
}

const AVERAGE = /avg [\d.]+ tok\/s/
const RUNNING = "esc interrupt"

export default defineRecorder({
  config: ({ plugin, options }) => ({ "cli.json": { plugins: [{ package: plugin, options }], tabs: { mode: "off" } } }),
  sessions: [{ project: "web", title: "Explain the event loop" }],
  attach: true,
  viewport: { width: 1280, height: 600 },
  ready: { label: "the session", test: (lines) => lines.some((line) => line.includes("Explain the event loop")) },
  steps: {
    live: {
      usage: "live                      wait for the average while the model streams",
      run: (ctx) => until(ctx, "No average while streaming", (screen) => AVERAGE.test(screen) && screen.includes(RUNNING)),
    },
    idle: {
      usage: "idle                      wait for the turn to end with the average still showing",
      run: (ctx) => until(ctx, "No average after the turn", (screen) => AVERAGE.test(screen) && !screen.includes(RUNNING)),
    },
  },
})
