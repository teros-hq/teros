import { expect, it } from "bun:test"
import { emailAppOrigin, notificationBanner, workspaceUrl } from "../../src/lib/email-links"

it("[MUW-AC-16] rejects unsafe Cloud destinations and preserves the configured environment", () => {
  for (const raw of [undefined, "", "broken", "http://localhost:3000", "https://127.0.0.1",
    "https://os.teros.ai@localhost", "https://os.teros.ai.invalid", "https://os.teros.ai/path"]) {
    expect(emailAppOrigin(raw, true)).toBeUndefined()
  }
  for (const host of ["os", "pre-os", "raw-os"]) {
    expect(emailAppOrigin(`https://${host}.teros.ai/`, true)).toBe(`https://${host}.teros.ai`)
  }
})

it("[MUW-AC-16] accepts local and self-hosted origins", () => {
  for (const origin of ["http://localhost:10002", "https://team.example.org"]) {
    expect(emailAppOrigin(origin + "/", false)).toBe(origin)
  }
  expect(emailAppOrigin("javascript:alert(1)", false)).toBeUndefined()
})

it("[DEP-REQ-15] the notification banner opens the configured frontend, never Cloud by default", () => {
  expect(notificationBanner("https://pre-os.teros.ai")).toContain('href="https://pre-os.teros.ai"')
  expect(notificationBanner("http://localhost:10002")).toContain('href="http://localhost:10002"')
  for (const origin of ["https://pre-os.teros.ai", "http://localhost:10002", undefined]) {
    expect(notificationBanner(origin)).not.toContain("https://os.teros.ai")
  }
  expect(notificationBanner(undefined)).not.toContain("<a ")
})

it("[MUW-REQ-15] workspace links live on the frontend origin", () => {
  expect(workspaceUrl("https://pre-os.teros.ai", "work_a b")).toBe("https://pre-os.teros.ai/workspace/work_a%20b")
})
