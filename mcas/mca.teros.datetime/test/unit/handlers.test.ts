import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { Settings } from "luxon"
import { handleToolCall } from "./_dispatcher"

const NOW = Date.parse("2026-06-05T08:00:00.000Z")
const original = { now: Settings.now, defaultZone: Settings.defaultZone }

beforeAll(() => {
  Settings.now = () => NOW
  Settings.defaultZone = "Europe/Madrid"
})

afterAll(() => {
  Settings.now = original.now
  Settings.defaultZone = original.defaultZone
})

async function call(name: string, args: unknown): Promise<Record<string, unknown>> {
  const result = await handleToolCall(name, args)
  expect(result.isError).toBeUndefined()
  expect(result.content[0].type).toBe("text")
  return JSON.parse(result.content[0].text)
}

async function callError(name: string, args: unknown): Promise<string> {
  const result = await handleToolCall(name, args)
  expect(result.isError).toBe(true)
  return result.content[0].text
}

const CANNOT_PARSE_SUFFIX =
  '. Accepted formats: ISO 8601, Unix timestamp (seconds or ms), RFC 2822, SQL, or common formats like "yyyy-MM-dd HH:mm:ss", "dd/MM/yyyy", etc.'

describe("get-current", () => {
  it("Europe/Madrid on a June instant → full rich response at CEST", async () => {
    expect(await call("get-current", { timezone: "Europe/Madrid" })).toEqual({
      iso: "2026-06-05T10:00:00.000+02:00",
      unix_seconds: NOW / 1000,
      unix_ms: NOW,
      human: "Friday, 5 June 2026 10:00:00",
      date: "2026-06-05",
      time: "10:00:00",
      weekday: "Friday",
      timezone: "Europe/Madrid",
      offset_minutes: 120,
      offset_human: "+02:00",
    })
  })

  it("Europe/Madrid on a January instant → CET", async () => {
    Settings.now = () => Date.parse("2026-01-15T08:00:00.000Z")
    try {
      const result = await call("get-current", { timezone: "Europe/Madrid" })
      expect(result.iso).toBe("2026-01-15T09:00:00.000+01:00")
      expect(result.offset_minutes).toBe(60)
    } finally {
      Settings.now = () => NOW
    }
  })

  it("Asia/Tokyo differs from the default zone", async () => {
    const result = await call("get-current", { timezone: "Asia/Tokyo" })
    expect(result.iso).toBe("2026-06-05T17:00:00.000+09:00")
    expect(result.offset_minutes).toBe(540)
  })

  it("no timezone → default zone", async () => {
    const result = await call("get-current", {})
    expect(result.timezone).toBe("Europe/Madrid")
    expect(result.iso).toBe("2026-06-05T10:00:00.000+02:00")
  })

  it("Moment-style format → formatted plus the rich fields", async () => {
    const result = await call("get-current", { timezone: "UTC", format: "YYYY-MM-DD dddd" })
    expect(result.formatted).toBe("2026-06-05 Friday")
    expect(result.iso).toBe("2026-06-05T08:00:00.000Z")
  })

  it("invalid timezone → Error naming the zone", async () => {
    expect(await callError("get-current", { timezone: "Marte/Cráter" })).toBe(
      'Error: Invalid timezone "Marte/Cráter": unsupported zone',
    )
  })
})

describe("format", () => {
  it("ISO → custom format in the requested zone", async () => {
    expect(
      await call("format", {
        datetime: "2026-06-05T10:30:00.000Z",
        format: "yyyy-MM-dd HH:mm",
        timezone: "America/New_York",
      }),
    ).toEqual({
      formatted: "2026-06-05 06:30",
      iso: "2026-06-05T06:30:00.000-04:00",
      unix_seconds: 1780655400,
      unix_ms: 1780655400000,
      timezone: "America/New_York",
    })
  })

  it("inputFormat parses a non-ISO input", async () => {
    const result = await call("format", { datetime: "05/06/2026", inputFormat: "dd/MM/yyyy", format: "yyyy-MM-dd" })
    expect(result.formatted).toBe("2026-06-05")
  })

  it("Unix seconds input is read as UTC", async () => {
    const result = await call("format", { datetime: "1780655400", format: "HH:mm" })
    expect(result.formatted).toBe("10:30")
    expect(result.timezone).toBe("UTC")
  })

  it("unparsable datetime → Error listing the accepted formats", async () => {
    expect(await callError("format", { datetime: "no-es-fecha", format: "yyyy" })).toBe(
      `Error: Cannot parse "no-es-fecha"${CANNOT_PARSE_SUFFIX}`,
    )
  })

  it("inputFormat that does not match → Error with luxon's reason", async () => {
    expect(await callError("format", { datetime: "2026-06-05", inputFormat: "dd/MM/yyyy", format: "yyyy" })).toStartWith(
      'Error: Invalid datetime "2026-06-05" for format "dd/MM/yyyy": unparsable.',
    )
  })
})

describe("parse", () => {
  it("ISO with offset → rich response in the default zone", async () => {
    const result = await call("parse", { datetime: "2026-06-05T10:00:00.000+02:00" })
    expect(result.valid).toBe(true)
    expect(result.unix_ms).toBe(Date.parse("2026-06-05T10:00:00.000+02:00"))
    expect(result.iso).toBe("2026-06-05T10:00:00.000+02:00")
    expect(result.timezone).toBe("Europe/Madrid")
  })

  it.each([
    ["2026-06-05 10:00:00", "2026-06-05T10:00:00.000+02:00"],
    ["Fri, 05 Jun 2026 08:00:00 GMT", "2026-06-05T10:00:00.000+02:00"],
    ["1780646400000", "2026-06-05T08:00:00.000Z"],
    ["05/06/2026", "2026-06-05T00:00:00.000+02:00"],
    ["5 June 2026", "2026-06-05T00:00:00.000+02:00"],
  ])("%s → %s", async (datetime, iso) => {
    expect((await call("parse", { datetime })).iso).toBe(iso)
  })

  it("explicit format", async () => {
    const result = await call("parse", { datetime: "2026-06-05 10:00", format: "yyyy-MM-dd HH:mm" })
    expect(result.iso).toBe("2026-06-05T10:00:00.000+02:00")
  })

  it("unparsable → Error listing the accepted formats", async () => {
    expect(await callError("parse", { datetime: "garbage" })).toBe(`Error: Cannot parse "garbage"${CANNOT_PARSE_SUFFIX}`)
  })
})

describe("convert-timezone", () => {
  it("Madrid wall time → New York, same instant", async () => {
    const result = (await call("convert-timezone", {
      datetime: "2026-06-05T10:00:00",
      fromTimezone: "Europe/Madrid",
      toTimezone: "America/New_York",
    })) as { original: Record<string, unknown>; converted: Record<string, unknown> }
    expect(result.original.iso).toBe("2026-06-05T10:00:00.000+02:00")
    expect(result.converted.iso).toBe("2026-06-05T04:00:00.000-04:00")
    expect(result.converted.unix_ms).toBe(result.original.unix_ms)
  })

  it("Unix input ignores fromTimezone", async () => {
    const result = (await call("convert-timezone", {
      datetime: "1780646400",
      fromTimezone: "Asia/Tokyo",
      toTimezone: "Europe/Madrid",
    })) as { original: Record<string, unknown>; converted: Record<string, unknown> }
    expect(result.original.iso).toBe("2026-06-05T08:00:00.000Z")
    expect(result.converted.iso).toBe("2026-06-05T10:00:00.000+02:00")
  })

  it("invalid target zone → Error", async () => {
    expect(
      await callError("convert-timezone", { datetime: "2026-06-05T10:00:00", fromTimezone: "UTC", toTimezone: "Nope/Nada" }),
    ).toBe('Error: Invalid target timezone "Nope/Nada": unsupported zone')
  })

  it("unparsable datetime → Error", async () => {
    expect(await callError("convert-timezone", { datetime: "xx", fromTimezone: "UTC", toTimezone: "UTC" })).toBe(
      `Error: Cannot parse "xx"${CANNOT_PARSE_SUFFIX}`,
    )
  })
})

describe("add / subtract", () => {
  it("add {days: 5, hours: 2}", async () => {
    const result = (await call("add", {
      datetime: "2026-06-05T10:00:00.000Z",
      duration: { days: 5, hours: 2 },
      timezone: "UTC",
    })) as { original: Record<string, unknown>; result: Record<string, unknown>; duration: unknown }
    expect(result.original.iso).toBe("2026-06-05T12:00:00.000+02:00")
    expect(result.result.iso).toBe("2026-06-10T12:00:00.000Z")
    expect(result.duration).toEqual({ days: 5, hours: 2 })
  })

  it("subtract is the inverse", async () => {
    const result = (await call("subtract", {
      datetime: "2026-06-10T12:00:00.000Z",
      duration: { days: 5, hours: 2 },
      timezone: "UTC",
    })) as { result: Record<string, unknown> }
    expect(result.result.iso).toBe("2026-06-05T10:00:00.000Z")
  })

  it("add with an unparsable base → Error", async () => {
    expect(await callError("add", { datetime: "zz", duration: { days: 1 } })).toBe(
      `Error: Cannot parse "zz"${CANNOT_PARSE_SUFFIX}`,
    )
  })
})

describe("diff", () => {
  it("explicit unit", async () => {
    const result = await call("diff", {
      start: "2026-06-05T00:00:00.000Z",
      end: "2026-06-08T00:00:00.000Z",
      unit: "days",
    })
    expect(result.difference).toEqual({ value: 3, unit: "days", human: "3 days" })
  })

  it("singular human for a value of 1", async () => {
    const result = await call("diff", { start: "2026-06-05", end: "2026-06-06", unit: "days" })
    expect(result.difference).toEqual({ value: 1, unit: "days", human: "1 day" })
  })

  it("default unit is milliseconds", async () => {
    const result = await call("diff", { start: "2026-06-05T00:00:00.000Z", end: "2026-06-05T00:00:01.000Z" })
    expect(result.difference).toEqual({ value: 1000, unit: "milliseconds", human: "1000 milliseconds" })
  })

  it("unparsable end → Error naming that input", async () => {
    expect(await callError("diff", { start: "2026-06-05", end: "nope" })).toBe(`Error: Cannot parse "nope"${CANNOT_PARSE_SUFFIX}`)
  })

  it("unparsable start → Error naming the start", async () => {
    expect(await callError("diff", { start: "nope2", end: "2026-06-05" })).toBe(
      `Error: Cannot parse "nope2"${CANNOT_PARSE_SUFFIX}`,
    )
  })
})

describe("is-valid", () => {
  it("valid → parsed_as and timestamps", async () => {
    expect(await call("is-valid", { datetime: "2026-06-05" })).toEqual({
      valid: true,
      parsed_as: "2026-06-05T00:00:00.000+02:00",
      unix_seconds: 1780610400,
      unix_ms: 1780610400000,
    })
  })

  it("invalid → valid false with the reason, without throwing", async () => {
    expect(await call("is-valid", { datetime: "garbage" })).toEqual({
      valid: false,
      reason: `Cannot parse "garbage"${CANNOT_PARSE_SUFFIX}`,
    })
  })

  it("strict format", async () => {
    expect((await call("is-valid", { datetime: "05/06/2026", format: "dd/MM/yyyy" })).valid).toBe(true)
    expect((await call("is-valid", { datetime: "2026-06-05", format: "dd/MM/yyyy" })).valid).toBe(false)
  })
})

describe("dispatcher", () => {
  it("unknown tool → isError with the name", async () => {
    expect(await callError("no-existe", {})).toBe("Error: Tool 'no-existe' not found")
  })

  it("undefined args → isError", async () => {
    expect(await callError("diff", undefined)).toStartWith("Error: ")
  })
})
