import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { mkdtemp, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"

const realFetch = globalThis.fetch
let requests: string[] = []

beforeAll(() => {
  globalThis.fetch = (async (url: any) => {
    requests.push(String(url))
    return new Response(JSON.stringify({ success: true, url: "http://localhost:10001/static/uploads/x.png", mimeType: "image/png" }))
  }) as typeof fetch
})

afterEach(() => {
  requests = []
})

afterAll(() => {
  globalThis.fetch = realFetch
})

async function load(backendUrl: string, callbackUrl: string | undefined) {
  process.env.MCA_BACKEND_URL = backendUrl
  if (callbackUrl === undefined) delete process.env.MCA_CALLBACK_URL
  else process.env.MCA_CALLBACK_URL = callbackUrl
  return import(`../../src/lib/index.ts?case=${encodeURIComponent(backendUrl + "|" + callbackUrl)}`)
}

async function sampleFile() {
  const dir = await mkdtemp(join(tmpdir(), "msg-upload-"))
  const path = join(dir, "photo.png")
  await writeFile(path, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  return path
}

describe("messaging media upload address", () => {
  it("uploads through the container address when the browser address is this machine's localhost", async () => {
    const lib = await load("http://localhost:10001", "http://teros-backend:3000/mca/callback/app_1")
    const { url } = await lib.resolveUrl(undefined, await sampleFile())
    expect(requests).toEqual(["http://teros-backend:3000/api/media/upload"])
    expect(url).toBe("http://localhost:10001/static/uploads/x.png")
    expect(lib.objectUrlFor("obj_abc")).toBe("http://localhost:10001/objects/obj_abc")
  })

  it("keeps a public backend address", async () => {
    const lib = await load("https://teros.example.com", "http://host.docker.internal:3000/mca/callback/app_1")
    await lib.resolveUrl(undefined, await sampleFile())
    expect(requests).toEqual(["https://teros.example.com/api/media/upload"])
  })

  it("[BURL-AC-1] refuses to upload when MCA_BACKEND_URL is missing", async () => {
    delete process.env.MCA_BACKEND_URL
    delete process.env.MCA_CALLBACK_URL
    const lib = await import(`../../src/lib/index.ts?missing=${Date.now()}`)
    expect(() => lib.uploadBackendUrl()).toThrow(/MCA_BACKEND_URL/)
    expect(() => lib.objectUrlFor("obj_abc")).toThrow(/does not default to a Teros host/)
  })

  it("keeps the backend address when there is no callback address", async () => {
    const lib = await load("http://localhost:10001", undefined)
    await lib.resolveUrl(undefined, await sampleFile())
    expect(requests).toEqual(["http://localhost:10001/api/media/upload"])
  })
})
