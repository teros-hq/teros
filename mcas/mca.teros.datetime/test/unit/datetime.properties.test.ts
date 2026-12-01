/**
 * Properties fast-check de mca.teros.datetime (TER-503).
 *
 * Las tools son funciones puras de datos sobre luxon — postcondiciones:
 *   P1 add/subtract son inversas para durations de TIEMPO PURO (sin
 *      months/years: el clamping de fin de mes rompe la inversa).
 *   P2 diff es antisimétrico: diff(a,b) === -diff(b,a).
 *   P3 roundtrip: todo ISO emitido por add parsea valid:true.
 * Cada propiedad se demostró falsable con mutación dirigida (hunt P*).
 *
 * v0.9.1: mismo dispatcher de test que handlers.test.ts (./_dispatcher).
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import fc from "fast-check"
import { Settings } from "luxon"
import { handleToolCall } from "./_dispatcher"

const originalZone = Settings.defaultZone
beforeAll(() => {
  Settings.defaultZone = "UTC"
})
afterAll(() => {
  Settings.defaultZone = originalZone
})

type Rich = { iso: string }
type DiffResult = { difference: { value: number } }

async function call(name: string, args: unknown): Promise<Record<string, unknown>> {
  const result = await handleToolCall(name, args)
  expect(result.isError).toBeUndefined()
  return JSON.parse(result.content[0].text)
}

// Instantes en rango seguro (2000–2100) y durations de tiempo puro
const arbInstant = fc
  .integer({ min: 946684800000, max: 4102444800000 })
  .map((ms) => new Date(ms).toISOString())

const arbDuration = fc.record({
  days: fc.integer({ min: 0, max: 400 }),
  hours: fc.integer({ min: 0, max: 48 }),
  minutes: fc.integer({ min: 0, max: 120 }),
  seconds: fc.integer({ min: 0, max: 120 }),
})

describe("properties", () => {
  it("P1: subtract(add(dt, dur), dur) === dt (inversa exacta en tiempo puro)", async () => {
    await fc.assert(
      fc.asyncProperty(arbInstant, arbDuration, async (iso, duration) => {
        const added = (await call("add", { datetime: iso, duration })) as { original: Rich; result: Rich }
        const back = (await call("subtract", { datetime: added.result.iso, duration })) as { result: Rich }
        expect(back.result.iso).toBe(added.original.iso)
      }),
      { numRuns: 50 },
    )
  })

  it("P2: diff(a,b) === -diff(b,a) in milliseconds", async () => {
    await fc.assert(
      fc.asyncProperty(arbInstant, arbInstant, async (a, b) => {
        const ab = (await call("diff", { start: a, end: b })) as DiffResult
        const ba = (await call("diff", { start: b, end: a })) as DiffResult
        expect(ab.difference.value + ba.difference.value).toBe(0)
      }),
      { numRuns: 50 },
    )
  })

  it("P3: roundtrip — el result de add siempre parsea valid", async () => {
    await fc.assert(
      fc.asyncProperty(arbInstant, arbDuration, async (iso, duration) => {
        const added = (await call("add", { datetime: iso, duration })) as { result: Rich }
        const parsed = await call("parse", { datetime: added.result.iso })
        expect(parsed.valid).toBe(true)
      }),
      { numRuns: 50 },
    )
  })

  it("P4: diff(start, add(start, dur), 'milliseconds') === duración total en ms", async () => {
    await fc.assert(
      fc.asyncProperty(arbInstant, arbDuration, async (iso, duration) => {
        const added = (await call("add", { datetime: iso, duration })) as { result: Rich }
        const d = (await call("diff", { start: iso, end: added.result.iso })) as DiffResult
        const expectedMs =
          duration.days * 86400000 +
          duration.hours * 3600000 +
          duration.minutes * 60000 +
          duration.seconds * 1000
        expect(d.difference.value).toBe(expectedMs)
      }),
      { numRuns: 50 },
    )
  })
})
