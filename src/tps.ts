/** Average tokens per second from finished steps plus an estimate of the step being streamed. No OpenCode imports. */

export interface TpsOptions {
  /** Length of the averaged window, in milliseconds. */
  readonly windowMs: number
  /** Characters per token before a model has been calibrated. */
  readonly charsPerToken: number
  /** Learn tokens per character from finished steps, per model. */
  readonly calibrate: boolean
}

export const DEFAULT_OPTIONS: TpsOptions = {
  windowMs: 30 * 60_000,
  charsPerToken: 4,
  calibrate: true,
}

// A response that arrives in one piece has no measurable speed and would count as thousands of tokens per second.
const MIN_STREAM_MS = 100
// During a longer silence the model may reason without streaming it; those tokens are known only when the step ends.
const MAX_SILENCE_MS = 1000
const MIN_CALIBRATION_CHARS = 200
// Hidden reasoning is billed but never streamed, so an unclamped ratio would blow the estimate up.
const MIN_CHARS_PER_TOKEN = 2
const MAX_CHARS_PER_TOKEN = 6
const CALIBRATION_WEIGHT = 0.5

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0

function numberOption(value: unknown, fallback: number, min: number, max: number) {
  return typeof value === "number" && Number.isFinite(value) ? clamp(value, min, max) : fallback
}

/** Validates raw plugin options; anything malformed falls back to its default. */
export function parseOptions(raw: unknown): TpsOptions {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  return {
    windowMs: numberOption(input["windowMs"], DEFAULT_OPTIONS.windowMs, 1000, 86_400_000),
    charsPerToken: numberOption(input["charsPerToken"], DEFAULT_OPTIONS.charsPerToken, 1, 10),
    calibrate: typeof input["calibrate"] === "boolean" ? input["calibrate"] : DEFAULT_OPTIONS.calibrate,
  }
}

/** A finished step: billed tokens over the time from the first token to the end of the response. */
export interface StepRecord {
  /** The assistant message, so two windows that saw the same step store it once. */
  readonly id: string
  /** When the response ended, epoch ms. */
  readonly at: number
  readonly tokens: number
  readonly ms: number
}

export interface ModelHistory {
  readonly ratio?: number
  readonly records: readonly StepRecord[]
}

/** Reads one model's saved history, dropping anything malformed. */
export function readHistory(value: unknown): ModelHistory {
  const { ratio, records } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>
  const valid = (Array.isArray(records) ? records : []).filter(
    (record): record is StepRecord =>
      typeof record?.id === "string" && positive(record.at) && positive(record.tokens) && positive(record.ms),
  )
  return positive(ratio) ? { ratio, records: valid } : { records: valid }
}

/** Keeps the records within `windowMs` of the newest one, so an idle model keeps its last average. */
function recent(records: readonly StepRecord[], windowMs: number) {
  const newest = records.reduce((latest, record) => Math.max(latest, record.at), 0)
  return records.filter((record) => newest - record.at <= windowMs)
}

export interface FinishedStep {
  readonly modelKey: string
  readonly record: StepRecord
  /** Characters streamed during the step, for calibration. */
  readonly chars: number
}

/** Adds a finished step to a model's history and updates its tokens-per-character ratio. */
export function addStep(history: ModelHistory, step: FinishedStep, options: TpsOptions): ModelHistory {
  if (history.records.some((record) => record.id === step.record.id)) return history
  const records = recent([...history.records, step.record], options.windowMs)
  if (!options.calibrate || step.chars < MIN_CALIBRATION_CHARS) return { ...history, records }
  const observed = clamp(step.record.tokens / step.chars, 1 / MAX_CHARS_PER_TOKEN, 1 / MIN_CHARS_PER_TOKEN)
  const ratio =
    history.ratio === undefined
      ? observed
      : history.ratio * (1 - CALIBRATION_WEIGHT) + observed * CALIBRATION_WEIGHT
  return { ratio, records }
}

interface ActiveStep {
  readonly messageID: string
  readonly modelKey: string
  startedAt: number
  outputAt: number
  streamedAt?: number
  /** Streamed characters and the time they took, for the live estimate. */
  chars: number
  ms: number
}

/** The step streaming in each session. All times are the server's event times. */
export class ActiveSteps {
  private readonly steps = new Map<string, ActiveStep>()

  started(sessionID: string, messageID: string, modelKey: string, startedAt: number) {
    this.steps.set(sessionID, { messageID, modelKey, startedAt, outputAt: startedAt, chars: 0, ms: 0 })
  }

  /** Waiting for the first token is not output speed. OpenCode before 2.3 does not report it, so the wait counts there. */
  firstToken(sessionID: string, messageID: string, at: number) {
    const step = this.find(sessionID, messageID)
    if (step) step.startedAt = step.outputAt = at
  }

  /** Adds streamed text. `whole` marks text that took all the time since the last output to write, like tool input. */
  output(sessionID: string, messageID: string, chars: number, at: number, whole = false) {
    const step = this.find(sessionID, messageID)
    if (!step) return
    const elapsed = Math.max(0, at - step.outputAt)
    step.ms += whole ? elapsed : Math.min(elapsed, MAX_SILENCE_MS)
    step.chars += chars
    step.outputAt = at
  }

  /** The response ended. Tools may still run, and their time must not count as generation. */
  streamed(sessionID: string, messageID: string, at: number) {
    const step = this.find(sessionID, messageID)
    if (step) step.streamedAt = at
  }

  /** Removes the step and returns it with its real usage, or undefined when there is nothing to average. */
  ended(sessionID: string, messageID: string, tokens: number, at: number): FinishedStep | undefined {
    const step = this.find(sessionID, messageID)
    if (!step) return undefined
    this.steps.delete(sessionID)
    const end = step.streamedAt ?? at
    const ms = end - step.startedAt
    if (!(tokens > 0) || ms < MIN_STREAM_MS) return undefined
    return { modelKey: step.modelKey, record: { id: messageID, at: end, tokens, ms }, chars: step.chars }
  }

  /** Drops an unfinished step; returns whether there was one. */
  clear(sessionID: string) {
    return this.steps.delete(sessionID)
  }

  get(sessionID: string): Readonly<ActiveStep> | undefined {
    return this.steps.get(sessionID)
  }

  private find(sessionID: string, messageID: string) {
    const step = this.steps.get(sessionID)
    return step?.messageID === messageID ? step : undefined
  }
}

/** Tokens per second over the finished steps, blended with the active step once it has produced output. */
export function averageTps(
  history: ModelHistory,
  active: Readonly<ActiveStep> | undefined,
  options: TpsOptions,
): number | undefined {
  let tokens = 0
  let ms = 0
  for (const record of recent(history.records, options.windowMs)) {
    tokens += record.tokens
    ms += record.ms
  }
  if (active && active.chars > 0 && active.ms >= MIN_STREAM_MS) {
    tokens += active.chars * (history.ratio ?? 1 / options.charsPerToken)
    ms += active.ms
  }
  return tokens > 0 && ms > 0 ? tokens / (ms / 1000) : undefined
}

export function formatTps(tokensPerSecond: number | undefined) {
  if (!positive(tokensPerSecond)) return undefined
  // Switch before toFixed(1) would print "10.0".
  const value = tokensPerSecond < 9.95 ? tokensPerSecond.toFixed(1) : String(Math.round(tokensPerSecond))
  return `avg ${value} tok/s`
}
