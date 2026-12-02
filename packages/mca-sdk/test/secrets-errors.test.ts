import { describe, expect, it } from "bun:test"
import { systemSecretsMissingError, userSecretsMissingError } from "../src/secrets-errors"

/** Classified shape MCAs pass through unchanged (mca.github's ALREADY_CLASSIFIED_RE). */
const CLASSIFIED_RE = /^\[[A-Z_]+\] [\s\S]*\nWhat to do: /

describe("secrets lookup errors (TCR-REQ-14)", () => {
  it("[TCR-AC-15] missing system secrets are APP_NOT_CONFIGURED, keep the backend text and forbid other tools of the app", () => {
    const err = systemSecretsMissingError(undefined)
    expect(err.message).toStartWith(
      "[APP_NOT_CONFIGURED] No system secrets available\nWhat to do: ",
    )
    expect(err.message).toContain("do not call any other tool of this app")
    expect(err.message).toContain("an admin has to configure it")
    expect(err.message).toMatch(CLASSIFIED_RE)
  })

  it("[TCR-AC-15] missing user credentials are AUTH_REQUIRED: the person connects the app, the agent does not", () => {
    const err = userSecretsMissingError("No user credentials configured for this app")
    expect(err.message).toStartWith(
      "[AUTH_REQUIRED] No user credentials configured for this app\nWhat to do: ",
    )
    expect(err.message).toContain("do not call any other tool of this app")
    expect(err.message).toContain("they connect the app themselves in Teros")
    expect(err.message).not.toContain("show-app-auth")
    expect(err.message).toMatch(CLASSIFIED_RE)
  })
})
