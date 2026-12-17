/** The engine that runs the programs of agents and flows. */

import { describe, expect, it } from "bun:test"
import { type ProgramOptions, runProgram } from "../src/code-engine/index"

const run = (code: string, more: Partial<ProgramOptions> = {}) =>
  runProgram({
    code,
    typescript: true,
    prelude: 'globalThis.ask = (n) => host("ask", { n });',
    given: {},
    call: async (_name, args) => args.n,
    timeoutMs: 5_000,
    ...more,
  })

describe("runProgram", () => {
  it("[RUNC-AC-2] takes TypeScript, loops over calls and returns the value", async () => {
    const result = await run(`
      interface Page { n: number }
      const pages: Page[] = [];
      for (let n = 1; n <= 200; n++) pages.push({ n: (await ask(n)) as number });
      return pages.filter((p): p is Page => p.n % 50 === 0).map((p) => p.n);`)
    expect(result).toMatchObject({ ok: true, value: [50, 100, 150, 200] })
  })

  it("[RUNC-AC-5] reaches nothing of the process", async () => {
    const result = await run(`
      const make = (await ask(1).constructor.constructor) ?? Function;
      return ['process', 'require', 'fetch', 'Bun', 'postMessage', 'WebAssembly', 'host', 'given']
        .map((name) => make('return typeof ' + name)());`)
    expect(result).toMatchObject({ ok: true, value: Array(8).fill("undefined") })
  })

  it("[RUNC-AC-6] a loop ends at its limit and does not stop this process", async () => {
    let ticks = 0
    const timer = setInterval(() => ticks++, 10)
    const result = await run("while (true) {}", { timeoutMs: 400 })
    clearInterval(timer)
    expect(result).toMatchObject({ ok: false, why: "timeout" })
    expect(ticks).toBeGreaterThan(15)
  })

  it("[RUNC-AC-7] one call too many ends the run, with the log so far", async () => {
    const asked: unknown[] = []
    const result = await run("for (let n = 1; ; n++) { await ask(n); console.log(n) }", {
      maxCalls: 3,
      call: async (_name, args) => void asked.push(args.n),
    })
    expect(result).toMatchObject({ ok: false, why: "calls", logs: ["1", "2", "3"] })
    expect(asked).toEqual([1, 2, 3])
  })

  it("[RUNC-AC-7] stopping it leaves no later call", async () => {
    const controller = new AbortController()
    let asked = 0
    const result = await run("for (let n = 1; ; n++) await ask(n)", {
      signal: controller.signal,
      call: async () => {
        if (++asked === 5) controller.abort()
      },
    })
    const then = asked
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(result).toMatchObject({ ok: false, why: "stopped" })
    expect(asked).toBe(then)
  })

  it("makes no more calls at once than it is told", async () => {
    let now = 0
    let most = 0
    const result = await run("return (await Promise.all([1,2,3,4,5,6,7,8].map(ask))).length", {
      maxCallsAtOnce: 3,
      call: async () => {
        most = Math.max(most, ++now)
        await new Promise((resolve) => setTimeout(resolve, 10))
        now--
      },
    })
    expect(result).toMatchObject({ ok: true, value: 8 })
    expect(most).toBe(3)
  })

  it("[RUNC-AC-8] an error says its line", async () => {
    expect(await run("const a: number = 1;\nconst b = a as any;\nreturn b.c.d;")).toMatchObject({
      why: "error",
      name: "TypeError",
      line: 3,
    })
    expect(await run("const a = 1;\nreturn {{;")).toMatchObject({ name: "SyntaxError", line: 2 })
  })

  it("the error of a call can be caught", async () => {
    const result = await run("try { await ask(1) } catch (e) { return (e as Error).message }", {
      call: async () => {
        throw new Error("too many requests")
      },
    })
    expect(result).toMatchObject({ ok: true, value: "too many requests" })
  })

  it("a log without end is cut", async () => {
    const result = await run(`for (let i = 0; i < 1000; i++) console.log('x'.repeat(1000))`)
    expect(result.ok).toBe(true)
    expect(result.logs.join("").length).toBeLessThan(101_000)
  })
})
