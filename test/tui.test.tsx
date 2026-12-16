/** @jsxImportSource @opentui/solid */
import { afterEach, describe, expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createStore, reconcile } from "solid-js/store"
import compiledPlugin from "../dist/tui.js"
import sourcePlugin from "../src/tui"
import type { ModelHistory } from "../src/tps"

type File = { byModel: Record<string, ModelHistory> }
type Window = Awaited<ReturnType<typeof openWindow>>

const theme: any = new Proxy(RGBA.fromInts(128, 128, 128, 255), {
  get: (target, property) => (property in target ? (target as any)[property] : theme),
})
const views: Awaited<ReturnType<typeof testRender>>[] = []

/** One TUI window showing session `s1`. Windows given the same `disk` share a storage file, like the host's. */
async function openWindow(plugin: typeof sourcePlugin, disk: { file: File } = { file: { byModel: {} } }) {
  const handlers = new Map<string, Set<(event: any) => void>>()
  const [store, setStore] = createStore<File>(structuredClone(disk.file))
  const [session, setSession] = createStore({ model: { providerID: "p", id: "m" } })
  let claim: any
  let registered = true
  const context: any = {
    theme,
    options: {},
    storage: {
      store: () => [
        store,
        async (mutate: (draft: File) => void) => {
          const draft = structuredClone(disk.file)
          mutate(draft)
          disk.file = JSON.parse(JSON.stringify(draft))
          setStore(reconcile(structuredClone(disk.file)))
        },
      ],
    },
    data: {
      on(type: string, handler: (event: any) => void) {
        const set = handlers.get(type) ?? new Set()
        handlers.set(type, set.add(handler))
        return () => set.delete(handler)
      },
      session: { get: () => session },
    },
    ui: { slot: (input: any) => ((claim = input), () => void (registered = false)) },
  }
  const cleanup = plugin.setup(context) as () => void
  const view = await testRender(
    () => (
      <box flexDirection="row" width={40} height={1}>
        {claim.render({ sessionID: "s1", mode: "normal", showDetails: true })}
      </box>
    ),
    { width: 40, height: 1 },
  )
  views.push(view)
  return {
    disk,
    slot: claim.append as string,
    selectModel: (id: string) => setSession("model", { providerID: "p", id }),
    emit(type: string, created: number, data: Record<string, unknown> = {}) {
      const event = { type, created, data: { sessionID: "s1", assistantMessageID: "m1", ...data } }
      for (const handler of handlers.get(type) ?? []) handler(event)
    },
    async text() {
      await view.renderOnce()
      return view.captureCharFrame().trim()
    },
    cleanup() {
      cleanup()
      return { registered, listeners: [...handlers.values()].reduce((total, set) => total + set.size, 0) }
    },
  }
}

afterEach(() => {
  for (const view of views.splice(0)) view.renderer.destroy()
})

const step = { model: { providerID: "p", id: "m" }, agent: "build" }
const usage = (output: number, reasoning = 0) => ({
  finish: "stop",
  tokens: { input: 10, output, reasoning, cache: { read: 0, write: 0 } },
})
const history = (tokens: number, ms: number): ModelHistory => ({ records: [{ id: "old", at: 1000, tokens, ms }] })

describe.each([
  ["source", sourcePlugin],
  ["dist", compiledPlugin as typeof sourcePlugin],
])("footer (%s)", (_name, plugin) => {
  test("shows the saved average at once and keeps it when the session is idle", async () => {
    const window = await openWindow(plugin, { file: { byModel: { "p/m": history(500, 10_000) } } })
    expect(window.slot).toBe("prompt.footer.status")
    expect(await window.text()).toBe("avg 50 tok/s")
    window.emit("session.execution.succeeded", 2000)
    expect(await window.text()).toBe("avg 50 tok/s")
  })

  test("waiting for the first token does not count, like in OpenCode's own tok/s", async () => {
    const window = await openWindow(plugin)
    window.emit("session.step.started", 10_000, { ...step, started: 10_000 })
    window.emit("session.step.first-token", 40_000)
    window.emit("session.text.delta", 41_000, { delta: "x".repeat(200) })
    expect(await window.text()).toBe("avg 50 tok/s")
    window.emit("session.step.streamed", 42_000)
    window.emit("session.step.ended", 42_000, usage(60, 40))
    await Promise.resolve()
    expect(await window.text()).toBe("avg 50 tok/s")
  })

  test("without a first-token event it measures from the request, not from the late step.started", async () => {
    const window = await openWindow(plugin)
    window.emit("session.step.started", 14_000, { ...step, started: 10_000 })
    window.emit("session.step.streamed", 14_020)
    window.emit("session.step.ended", 14_030, usage(150, 51))
    await Promise.resolve()
    expect(await window.text()).toBe("avg 50 tok/s")
  })

  test("a long tool call does not pull the number down", async () => {
    const window = await openWindow(plugin)
    window.emit("session.step.started", 1000, { ...step, started: 1000 })
    window.emit("session.text.delta", 2000, { delta: "x".repeat(200) })
    expect(await window.text()).toBe("avg 50 tok/s")
    window.emit("session.step.streamed", 2000)
    window.emit("session.step.ended", 602_000, usage(50))
    await Promise.resolve()
    expect(await window.text()).toBe("avg 50 tok/s")
  })

  test("tool input counts as output", async () => {
    const window = await openWindow(plugin)
    window.emit("session.step.started", 1000, { ...step, started: 1000 })
    window.emit("session.text.delta", 2000, { delta: "x".repeat(200) })
    window.emit("session.tool.input.ended", 5000, { id: "call", text: "x".repeat(1400) })
    expect(await window.text()).toBe("avg 100 tok/s")
    window.emit("session.step.ended", 5000, usage(400))
    await Promise.resolve()
    expect(window.disk.file.byModel["p/m"]!.ratio).toBe(0.25)
  })

  test("a failed step leaves the saved average untouched", async () => {
    const window = await openWindow(plugin, { file: { byModel: { "p/m": history(500, 10_000) } } })
    window.emit("session.step.started", 20_000, { ...step, started: 20_000 })
    window.emit("session.reasoning.delta", 30_000, { delta: "x".repeat(40) })
    expect(await window.text()).not.toBe("avg 50 tok/s")
    window.emit("session.step.failed", 30_000)
    expect(await window.text()).toBe("avg 50 tok/s")
    expect(window.disk.file.byModel["p/m"]!.records).toHaveLength(1)
  })

  test("follows the session's model", async () => {
    const window = await openWindow(plugin, {
      file: { byModel: { "p/m": history(500, 10_000), "p/fast": history(1200, 10_000) } },
    })
    window.selectModel("fast")
    expect(await window.text()).toBe("avg 120 tok/s")
    window.selectModel("unused")
    expect(await window.text()).toBe("")
  })

  test("two windows keep each other's steps and save a shared one once", async () => {
    const disk = { file: { byModel: {} } as File }
    const [first, second] = [await openWindow(plugin, disk), await openWindow(plugin, disk)]
    const run = async (window: Window, id: string) => {
      window.emit("session.step.started", 1000, { ...step, assistantMessageID: id, started: 1000 })
      window.emit("session.step.ended", 2000, { ...usage(50), assistantMessageID: id })
      await Promise.resolve()
    }
    await run(first, "only-first")
    await run(second, "only-second")
    await run(first, "both")
    await run(second, "both")
    expect(disk.file.byModel["p/m"]!.records.map((record) => record.id)).toEqual(["only-first", "only-second", "both"])
  })

  test("cleanup removes the slot and every listener", async () => {
    const window = await openWindow(plugin)
    expect(window.cleanup()).toEqual({ registered: false, listeners: 0 })
  })
})
