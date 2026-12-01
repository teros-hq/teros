import { describe, expect, it, mock } from "bun:test"
import { UserService } from "../../src/auth/user-service"

describe("UserService.completeOnboarding", () => {
  it("only completes onboarding for a user who accepted the terms", async () => {
    const findOneAndUpdate = mock((_filter: Record<string, unknown>) => Promise.resolve(null))
    const svc = new UserService({ collection: () => ({ findOneAndUpdate }) } as never)
    expect(await svc.completeOnboarding("usr_1")).toBeNull()
    const filter = findOneAndUpdate.mock.calls[0][0]
    expect(filter).toMatchObject({ userId: "usr_1", termsAcceptedAt: { $type: "date" } })
  })
})
