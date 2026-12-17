/** The words of a row of "Waiting for you": what is asked and since when (WAIT-REQ-3). */
import type { AppRequestStep } from "@teros/shared"
import type { TFunction } from "i18next"
import { getDateLocale } from "../../i18n"
import { humanToolLabel } from "../mca/primitives/utils"
import type { WaitingRow } from "./useWaiting"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const dayStart = (ms: number) => new Date(ms).setHours(0, 0, 0, 0)

/** "5 hours ago", "yesterday", "4 Dec". */
export function whenAgo(ms: number, t: TFunction, locale: string, now = Date.now()): string {
  const ago = now - ms
  const say = (n: number, unit: Intl.RelativeTimeFormatUnit) =>
    new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-n, unit)
  if (ago < MINUTE) return t("waiting.now")
  if (ago < HOUR) return say(Math.floor(ago / MINUTE), "minute")
  const days = Math.round((dayStart(now) - dayStart(ms)) / DAY)
  if (days === 0) return say(Math.floor(ago / HOUR), "hour")
  if (days < 7) return say(days, "day")
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(ms)
}

/** "for Tuesday", "for 4 December". `day` is a date without time: YYYY-MM-DD. */
export function dueOn(day: string, t: TFunction, locale: string, now = Date.now()): string {
  const [y, m, d] = day.split("-").map(Number)
  const at = new Date(y, m - 1, d).getTime()
  const days = Math.round((at - dayStart(now)) / DAY)
  const date = new Intl.DateTimeFormat(
    locale,
    days > 0 && days < 7 ? { weekday: "long" } : { day: "numeric", month: "long" },
  ).format(at)
  return t("waiting.due", { date })
}

/** "Bruno", as people name who works with them. */
export const shortName = (name: string) => name.split(" ")[0]

/** "Iris and Maya". */
export const namesOf = (names: string[]) =>
  new Intl.ListFormat(getDateLocale(), { type: "conjunction" }).format(names)

/** What is asked of an app, for the agents that need it. @spec PREQ-REQ-6 */
export function appQuestion(
  { step, connects, app, agents }: {
    step: AppRequestStep["kind"]
    connects: boolean
    app: string
    agents: string[]
  },
  t: TFunction,
): string {
  const key = step === "access" ? "access" : connects ? "connect" : "install"
  return t(`requests.ask.${key}`, {
    app,
    names: namesOf(agents.map(shortName)),
    count: agents.length,
  })
}

/** The agents that wait in a row: several can wait for the same app. */
export const agentsOf = (row: WaitingRow) =>
  row.kind === "app" ? row.agents : row.agent ? [row.agent] : []

/** Who asks, in one word; a thing without an agent says so. */
export const askerOf = (row: WaitingRow, t: TFunction) =>
  row.agent ? shortName(row.agent.name) : t("waiting.someAgent")

/** @spec WAIT-REQ-3 */
export function questionOf(row: WaitingRow, t: TFunction): string {
  switch (row.kind) {
    case "permission":
      return t("waiting.permissionTitle", {
        name: askerOf(row, t),
        tool: humanToolLabel(row.title),
      })
    case "app":
      return appQuestion(
        {
          step: row.step,
          connects: row.connects,
          app: row.title,
          agents: row.agents.map((a) => a.name),
        },
        t,
      )
    case "terminal":
      return t("waiting.terminalTitle", { name: row.title })
    default:
      return row.title
  }
}

/** What it is, and since when or for when. */
export function metaOf(row: WaitingRow, t: TFunction, locale: string): string {
  const when =
    row.kind !== "task"
      ? whenAgo(row.since, t, locale)
      : row.plannedFor
        ? dueOn(row.plannedFor, t, locale)
        : t("waiting.noDate")
  return `${t(`waiting.kind.${row.kind}`)}, ${when}`
}
