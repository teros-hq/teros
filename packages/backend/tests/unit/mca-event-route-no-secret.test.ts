import { describe, expect, it } from "bun:test"
import { isCloudEdition } from "@teros/shared"
import { handleMcaEventRoute } from "../../src/bootstrap/http-server"

function fakeRes() {
  const res: any = { status: 0, body: "" }
  res.writeHead = (status: number) => {
    res.status = status
    return res
  }
  res.end = (body?: string) => {
    res.body = body ?? ""
  }
  return res
}

describe(`POST /api/mca-event on an install with no mca.json (${isCloudEdition() ? "cloud" : "self-hosted"})`, () => {
  it("self-hosted answers 401 without naming internal paths; the cloud keeps origin/dev's answer", async () => {
    const res = fakeRes()
    const req: any = { headers: { authorization: "Bearer guess" }, [Symbol.asyncIterator]: async function* () {} }
    await handleMcaEventRoute(req, res, { dispatch: async () => {} } as any)
    if (isCloudEdition()) {
      expect(res.status).toBe(500)
    } else {
      expect(res.status).toBe(401)
      expect(res.body).not.toContain(".secrets")
    }
  })
})
