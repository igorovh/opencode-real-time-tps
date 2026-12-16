// @bun
import { createComponent as _$createComponent } from "@opentui/solid";
import { effect as _$effect } from "@opentui/solid";
import { insert as _$insert } from "@opentui/solid";
import { setProp as _$setProp } from "@opentui/solid";
import { createElement as _$createElement } from "@opentui/solid";
import { Plugin } from "@opencode/plugin/tui";
import { Show, createMemo, createSignal } from "solid-js";

var DEFAULT_OPTIONS = {
  windowMs: 30 * 60000,
  charsPerToken: 4,
  calibrate: true
};
var MIN_STREAM_MS = 100;
var MAX_SILENCE_MS = 1000;
var MIN_CALIBRATION_CHARS = 200;
var MIN_CHARS_PER_TOKEN = 2;
var MAX_CHARS_PER_TOKEN = 6;
var CALIBRATION_WEIGHT = 0.5;
var clamp = (value, min, max) => Math.min(max, Math.max(min, value));
var positive = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
function numberOption(value, fallback, min, max) {
  return typeof value === "number" && Number.isFinite(value) ? clamp(value, min, max) : fallback;
}
function parseOptions(raw) {
  const input = raw && typeof raw === "object" ? raw : {};
  return {
    windowMs: numberOption(input["windowMs"], DEFAULT_OPTIONS.windowMs, 1000, 86400000),
    charsPerToken: numberOption(input["charsPerToken"], DEFAULT_OPTIONS.charsPerToken, 1, 10),
    calibrate: typeof input["calibrate"] === "boolean" ? input["calibrate"] : DEFAULT_OPTIONS.calibrate
  };
}
function readHistory(value) {
  const { ratio, records } = value && typeof value === "object" ? value : {};
  const valid = (Array.isArray(records) ? records : []).filter((record) => typeof record?.id === "string" && positive(record.at) && positive(record.tokens) && positive(record.ms));
  return positive(ratio) ? { ratio, records: valid } : { records: valid };
}
function recent(records, windowMs) {
  const newest = records.reduce((latest, record) => Math.max(latest, record.at), 0);
  return records.filter((record) => newest - record.at <= windowMs);
}
function addStep(history, step, options) {
  if (history.records.some((record) => record.id === step.record.id))
    return history;
  const records = recent([...history.records, step.record], options.windowMs);
  if (!options.calibrate || step.chars < MIN_CALIBRATION_CHARS)
    return { ...history, records };
  const observed = clamp(step.record.tokens / step.chars, 1 / MAX_CHARS_PER_TOKEN, 1 / MIN_CHARS_PER_TOKEN);
  const ratio = history.ratio === undefined ? observed : history.ratio * (1 - CALIBRATION_WEIGHT) + observed * CALIBRATION_WEIGHT;
  return { ratio, records };
}

class ActiveSteps {
  steps = new Map;
  started(sessionID, messageID, modelKey, startedAt) {
    this.steps.set(sessionID, { messageID, modelKey, startedAt, outputAt: startedAt, chars: 0, ms: 0 });
  }
  firstToken(sessionID, messageID, at) {
    const step = this.find(sessionID, messageID);
    if (step)
      step.startedAt = step.outputAt = at;
  }
  output(sessionID, messageID, chars, at, whole = false) {
    const step = this.find(sessionID, messageID);
    if (!step)
      return;
    const elapsed = Math.max(0, at - step.outputAt);
    step.ms += whole ? elapsed : Math.min(elapsed, MAX_SILENCE_MS);
    step.chars += chars;
    step.outputAt = at;
  }
  streamed(sessionID, messageID, at) {
    const step = this.find(sessionID, messageID);
    if (step)
      step.streamedAt = at;
  }
  ended(sessionID, messageID, tokens, at) {
    const step = this.find(sessionID, messageID);
    if (!step)
      return;
    this.steps.delete(sessionID);
    const end = step.streamedAt ?? at;
    const ms = end - step.startedAt;
    if (!(tokens > 0) || ms < MIN_STREAM_MS)
      return;
    return { modelKey: step.modelKey, record: { id: messageID, at: end, tokens, ms }, chars: step.chars };
  }
  clear(sessionID) {
    return this.steps.delete(sessionID);
  }
  get(sessionID) {
    return this.steps.get(sessionID);
  }
  find(sessionID, messageID) {
    const step = this.steps.get(sessionID);
    return step?.messageID === messageID ? step : undefined;
  }
}
function averageTps(history, active, options) {
  let tokens = 0;
  let ms = 0;
  for (const record of recent(history.records, options.windowMs)) {
    tokens += record.tokens;
    ms += record.ms;
  }
  if (active && active.chars > 0 && active.ms >= MIN_STREAM_MS) {
    tokens += active.chars * (history.ratio ?? 1 / options.charsPerToken);
    ms += active.ms;
  }
  return tokens > 0 && ms > 0 ? tokens / (ms / 1000) : undefined;
}
function formatTps(tokensPerSecond) {
  if (!positive(tokensPerSecond))
    return;
  const value = tokensPerSecond < 9.95 ? tokensPerSecond.toFixed(1) : String(Math.round(tokensPerSecond));
  return `avg ${value} tok/s`;
}

var modelKeyOf = (model) => `${model.providerID}/${model.id}`;
var tui_default = Plugin.define({
  id: "real-time-tps",
  setup(context) {
    const options = parseOptions(context.options);
    const [saved, updateSaved] = context.storage.store("averages", {
      initial: {
        byModel: {}
      }
    });
    const active = new ActiveSteps;
    const [version, setVersion] = createSignal(0);
    const refresh = () => setVersion((value) => value + 1);
    const onOutput = (data, text, created, whole = false) => {
      active.output(data.sessionID, data.assistantMessageID, text.length, created, whole);
      refresh();
    };
    const onStop = (event) => {
      if (active.clear(event.data.sessionID))
        refresh();
    };
    const unsubscribes = [
      context.data.on("session.step.started", ({
        data
      }) => {
        active.started(data.sessionID, data.assistantMessageID, modelKeyOf(data.model), data.started);
      }),
      context.data.on("session.step.first-token", ({
        data,
        created
      }) => {
        active.firstToken(data.sessionID, data.assistantMessageID, created);
      }),
      context.data.on("session.text.delta", ({
        data,
        created
      }) => onOutput(data, data.delta, created)),
      context.data.on("session.reasoning.delta", ({
        data,
        created
      }) => onOutput(data, data.delta, created)),
      context.data.on("session.tool.input.ended", ({
        data,
        created
      }) => onOutput(data, data.text, created, true)),
      context.data.on("session.step.streamed", ({
        data,
        created
      }) => {
        active.streamed(data.sessionID, data.assistantMessageID, created);
      }),
      context.data.on("session.step.ended", ({
        data,
        created
      }) => {
        const tokens = data.tokens.output + data.tokens.reasoning;
        const step = active.ended(data.sessionID, data.assistantMessageID, tokens, created);
        if (!step)
          return refresh();
        updateSaved((draft) => {
          draft.byModel[step.modelKey] = addStep(readHistory(draft.byModel[step.modelKey]), step, options);
        }).catch(() => {});
      }),
      context.data.on("session.step.failed", onStop),
      context.data.on("session.execution.succeeded", onStop),
      context.data.on("session.execution.failed", onStop),
      context.data.on("session.execution.interrupted", onStop)
    ];
    const unregister = context.ui.slot({
      append: "prompt.footer.status",
      render: (props) => {
        const text = createMemo(() => {
          version();
          if (!props.sessionID)
            return;
          const step = active.get(props.sessionID);
          const model = context.data.session.get(props.sessionID)?.model;
          const modelKey = model ? modelKeyOf(model) : step?.modelKey;
          if (!modelKey)
            return;
          const current = step?.modelKey === modelKey ? step : undefined;
          return formatTps(averageTps(readHistory(saved.byModel[modelKey]), current, options));
        });
        return _$createComponent(Show, {
          get when() {
            return text();
          },
          get children() {
            var _el$ = _$createElement("text");
            _$setProp(_el$, "wrapMode", "none");
            _$setProp(_el$, "flexShrink", 0);
            _$insert(_el$, text);
            _$effect((_$p) => _$setProp(_el$, "fg", context.theme.text.muted, _$p));
            return _el$;
          }
        });
      }
    });
    return () => {
      for (const unsubscribe of unsubscribes)
        unsubscribe();
      unregister();
    };
  }
});
export {
  tui_default as default
};
