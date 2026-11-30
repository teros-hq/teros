import { describe, expect, it } from "bun:test"
import { isCloudEdition } from "@teros/shared"
import { mkdtempSync } from "fs"
import { tmpdir } from "os"
import { dirname, join } from "path"

const ENTRY = join(import.meta.dir, "..", "..", "src", "container-agent.ts")

describe(`container agent start (${isCloudEdition() ? "cloud" : "self-hosted"})`, () => {
  it("C-8/C-9: the cloud agent starts with any token and has no /v1/images, as dev; self-hosted refuses a placeholder token", async () => {
    const port = 20000 + Math.floor(Math.random() * 9000)
    const child = Bun.spawn([process.execPath, ENTRY], {
      env: {
        PATH: dirname(process.execPath),
        HOME: tmpdir(),
        TEROS_EDITION: process.env.TEROS_EDITION ?? "",
        CONTAINER_AGENT_TOKEN: "change me",
        MCA_BASE_PATH: mkdtempSync(join(tmpdir(), "teros-agent-")),
        CONTAINER_AGENT_PORT: String(port),
        CONTAINER_AGENT_HOST: "127.0.0.1",
        MCA_HOST_GATEWAY: "",
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    try {
      if (!isCloudEdition()) {
        expect(await child.exited).toBe(1)
        expect(await new Response(child.stderr).text()).toContain("placeholder")
        return
      }
      const deadline = Date.now() + 20_000
      let health = 0
      while (Date.now() < deadline && health !== 200) {
        health = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.status, () => 0)
        if (health !== 200) await Bun.sleep(200)
      }
      expect(health).toBe(200)
      const images = await fetch(`http://127.0.0.1:${port}/v1/images?name=teros/mca-runtime`, {
        headers: { Authorization: "Bearer change me" },
      })
      expect(images.status).toBe(404)
    } finally {
      child.kill()
      await child.exited
    }
  }, 30_000)
})
