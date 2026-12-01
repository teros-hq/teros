import { describe, expect, it } from "vitest"
import { unreadSince } from "./sectionRows"

describe("unreadSince — the sidebar shows only what arrived after the row was opened", () => {
  it("subtracts what was seen when the row was opened", () => {
    expect(unreadSince(5, 3)).toBe(2)
    expect(unreadSince(3, 3)).toBe(0)
    expect(unreadSince(4, 0)).toBe(4)
  })
  it("a count below what was seen was reset by a read: all of it is new", () => {
    expect(unreadSince(1, 3)).toBe(1)
  })
})
