import { describe, expect, test } from "bun:test"
import {
  ActiveSteps,
  DEFAULT_OPTIONS,
  addStep,
  averageTps,
  formatTps,
  parseOptions,
  readHistory,
  type ModelHistory,
} from "../src/tps"

const options = DEFAULT_OPTIONS
const MINUTE = 60_000
const empty: ModelHistory = { records: [] }
const record = (id: string, at: number, tokens: number, ms: number) => ({ id, at, tokens, ms })
const finished = (id: string, at: number, tokens: number, ms: number, chars = 0) => ({
  modelKey: "p/m",
  record: record(id, at, tokens, ms),
  chars,
})

describe("parseOptions", () => {
  test("malformed values fall back to the defaults", () => {
    expect(parseOptions(undefined)).toEqual(DEFAULT_OPTIONS)
    expect(parseOptions({ windowMs: "fast", charsPerToken: Number.NaN, calibrate: "yes" })).toEqual(DEFAULT_OPTIONS)
  })

  test("numbers are clamped to their range", () => {
    expect(parseOptions({ windowMs: 10, charsPerToken: 99, calibrate: false })).toEqual({
      windowMs: 1000,
      charsPerToken: 10,
      calibrate: false,
    })
  })
})

describe("readHistory", () => {
  test("drops malformed records and ratios", () => {
    const good = record("a", 1000, 50, 2000)
    expect(
      readHistory({ ratio: -1, records: [good, null, { ...good, ms: 0 }, { ...good, tokens: "5" }, { at: 1, tokens: 1, ms: 1 }] }),
    ).toEqual({ records: [good] })
    expect(readHistory(undefined)).toEqual({ records: [] })
    expect(readHistory({ ratio: 0.3, records: "x" })).toEqual({ ratio: 0.3, records: [] })
  })
})

describe("average", () => {
  test("weights steps by their duration", () => {
    const history = [finished("a", 1000, 100, 1000), finished("b", 9000, 100, 4000)].reduce(
      (current, step) => addStep(current, step, options),
      empty,
    )
    expect(averageTps(history, undefined, options)).toBe(40)
  })

  test("a step older than the window before the newest one stops counting", () => {
    let history = addStep(empty, finished("old", 0, 1000, 1000), options)
    history = addStep(history, finished("edge", MINUTE, 100, 1000), options)
    history = addStep(history, finished("new", 31 * MINUTE, 50, 1000), options)
    expect(history.records.map((item) => item.id)).toEqual(["edge", "new"])
    expect(averageTps(history, undefined, options)).toBe(75)
  })

  test("the same step saved by two windows counts once", () => {
    const once = addStep(empty, finished("a", 1000, 100, 1000, 1000), options)
    expect(addStep(once, finished("a", 1000, 100, 1000, 1000), options)).toEqual(once)
  })

  test("the active step joins the average only after its first output", () => {
    const history = { ratio: 0.5, records: [record("a", 1000, 500, 10_000)] }
    const steps = new ActiveSteps()
    steps.started("s", "m", "p/m", 20_000)
    expect(averageTps(history, steps.get("s"), options)).toBe(50)
    steps.output("s", "m", 200, 21_000)
    steps.output("s", "m", 200, 22_000)
    expect(averageTps(history, steps.get("s"), options)).toBeCloseTo(700 / 12)
  })
})

describe("ActiveSteps", () => {
  test("silence between outputs barely moves the live estimate, but counts once the step ends", () => {
    const steps = new ActiveSteps()
    steps.started("s", "m", "p/m", 1000)
    steps.output("s", "m", 400, 2000)
    steps.output("s", "m", 400, 12_000)
    expect(averageTps(empty, steps.get("s"), options)).toBe(100)
    expect(steps.ended("s", "m", 1100, 12_000)?.record).toEqual(record("m", 12_000, 1100, 11_000))
  })

  test("time spent in tools after the response does not count", () => {
    const steps = new ActiveSteps()
    steps.started("s", "m", "p/m", 1000)
    steps.streamed("s", "m", 3000)
    expect(steps.ended("s", "m", 100, 600_000)?.record).toEqual(record("m", 3000, 100, 2000))
    expect(steps.get("s")).toBeUndefined()
  })

  test("without a streamed event the step ends when it settles", () => {
    const steps = new ActiveSteps()
    steps.started("s", "m", "p/m", 1000)
    expect(steps.ended("s", "m", 100, 5000)?.record.ms).toBe(4000)
  })

  test("a step without tokens is dropped instead of averaged", () => {
    const steps = new ActiveSteps()
    steps.started("s", "m", "p/m", 1000)
    expect(steps.ended("s", "m", 0, 5000)).toBeUndefined()
    expect(steps.get("s")).toBeUndefined()
  })

  test("a response that arrives in one piece is not averaged", () => {
    const steps = new ActiveSteps()
    steps.started("s", "m", "p/m", 1000)
    steps.firstToken("s", "m", 5000)
    steps.output("s", "m", 500, 5017)
    expect(averageTps(empty, steps.get("s"), options)).toBeUndefined()
    steps.streamed("s", "m", 5017)
    expect(steps.ended("s", "m", 128, 9000)).toBeUndefined()
  })

  test("events of another message leave the current step alone", () => {
    const steps = new ActiveSteps()
    steps.started("s", "m2", "p/m", 1000)
    steps.output("s", "m1", 50, 2000)
    expect(steps.ended("s", "m1", 10, 3000)).toBeUndefined()
    expect(steps.get("s")).toMatchObject({ messageID: "m2", chars: 0 })
  })
})

describe("calibration", () => {
  test("blends each finished step into the model's ratio", () => {
    const first = addStep(empty, finished("a", 1000, 250, 1000, 1000), options)
    expect(first.ratio).toBe(0.25)
    expect(addStep(first, finished("b", 2000, 400, 1000, 1000), options).ratio).toBeCloseTo(0.325)
  })

  test("is limited to 2 to 6 characters per token", () => {
    expect(addStep(empty, finished("a", 1000, 5000, 1000, 1000), options).ratio).toBe(1 / 2)
    expect(addStep(empty, finished("a", 1000, 10, 1000, 1000), options).ratio).toBe(1 / 6)
  })

  test("skips short steps and can be turned off", () => {
    expect(addStep(empty, finished("a", 1000, 100, 1000, 199), options).ratio).toBeUndefined()
    expect(addStep(empty, finished("a", 1000, 100, 1000, 1000), { ...options, calibrate: false }).ratio).toBeUndefined()
  })
})

test("formatTps shows one decimal below 10 and hides empty values", () => {
  expect(formatTps(4.74)).toBe("avg 4.7 tok/s")
  expect(formatTps(9.96)).toBe("avg 10 tok/s")
  expect(formatTps(47.6)).toBe("avg 48 tok/s")
  expect(formatTps(0)).toBeUndefined()
  expect(formatTps(undefined)).toBeUndefined()
})
