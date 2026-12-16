/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { Show, createMemo, createSignal } from "solid-js"
import { ActiveSteps, addStep, averageTps, formatTps, parseOptions, readHistory, type ModelHistory } from "./tps"

const modelKeyOf = (model: { providerID: string; id: string }) => `${model.providerID}/${model.id}`

export default Plugin.define({
  id: "real-time-tps",
  setup(context) {
    const options = parseOptions(context.options)
    const [saved, updateSaved] = context.storage.store("averages", {
      initial: { byModel: {} as Record<string, ModelHistory> },
    })
    const active = new ActiveSteps()
    const [version, setVersion] = createSignal(0)
    const refresh = () => setVersion((value) => value + 1)

    type Step = { sessionID: string; assistantMessageID: string }
    const onOutput = (data: Step, text: string, created: number, whole = false) => {
      active.output(data.sessionID, data.assistantMessageID, text.length, created, whole)
      refresh()
    }
    const onStop = (event: { data: { sessionID: string } }) => {
      if (active.clear(event.data.sessionID)) refresh()
    }

    const unsubscribes = [
      context.data.on("session.step.started", ({ data }) => {
        // This event can come long after the request; `started` is when the request was sent.
        active.started(data.sessionID, data.assistantMessageID, modelKeyOf(data.model), data.started)
      }),
      context.data.on("session.step.first-token", ({ data, created }) => {
        active.firstToken(data.sessionID, data.assistantMessageID, created)
      }),
      context.data.on("session.text.delta", ({ data, created }) => onOutput(data, data.delta, created)),
      context.data.on("session.reasoning.delta", ({ data, created }) => onOutput(data, data.delta, created)),
      // OpenCode 2.5 sends no tool input deltas, only the whole input once the model has written it.
      context.data.on("session.tool.input.ended", ({ data, created }) => onOutput(data, data.text, created, true)),
      context.data.on("session.step.streamed", ({ data, created }) => {
        active.streamed(data.sessionID, data.assistantMessageID, created)
      }),
      context.data.on("session.step.ended", ({ data, created }) => {
        const tokens = data.tokens.output + data.tokens.reasoning
        const step = active.ended(data.sessionID, data.assistantMessageID, tokens, created)
        // With a record to save, the store update redraws, so the number never blinks in between.
        if (!step) return refresh()
        // Add to what is on disk instead of replacing it: every open TUI window writes this file.
        updateSaved((draft) => {
          draft.byModel[step.modelKey] = addStep(readHistory(draft.byModel[step.modelKey]), step, options)
        }).catch(() => {})
      }),
      context.data.on("session.step.failed", onStop),
      context.data.on("session.execution.succeeded", onStop),
      context.data.on("session.execution.failed", onStop),
      context.data.on("session.execution.interrupted", onStop),
    ]

    const unregister = context.ui.slot({
      append: "prompt.footer.status",
      render: (props) => {
        const text = createMemo(() => {
          version()
          if (!props.sessionID) return undefined
          const step = active.get(props.sessionID)
          const model = context.data.session.get(props.sessionID)?.model
          const modelKey = model ? modelKeyOf(model) : step?.modelKey
          if (!modelKey) return undefined
          const current = step?.modelKey === modelKey ? step : undefined
          return formatTps(averageTps(readHistory(saved.byModel[modelKey]), current, options))
        })
        return (
          <Show when={text()}>
            <text fg={context.theme.text.muted} wrapMode="none" flexShrink={0}>
              {text()}
            </text>
          </Show>
        )
      },
    })

    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe()
      unregister()
    }
  },
})
