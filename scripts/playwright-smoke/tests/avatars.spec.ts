/**
 * Agent avatars (TER-605) — URL resolution + animated upload, end-to-end
 * against the real API (no mocks). Covers the fixes in this stack:
 *   - PR B (TER-607): avatarUrl is resolved to a public URL in create and listAgents.
 *   - PR D (TER-609): uploading a GIF as an avatar is accepted, persists and is served as
 *     image/gif (it is not recompressed → the animation is preserved).
 *   - PR C (TER-608): the static serve returns the avatar (200) with its MIME.
 *
 * Asserts through the live client (window.teros) + page.request for HTTP.
 */
import { Buffer } from "node:buffer"
import { expect, test } from "../fixtures"
import { CONFIG } from "../helpers/config"
import { evalTeros, getPrimaryIds } from "../helpers/teros"

const ABS_URL = /^https?:\/\//

test.describe("avatares @avatars @agents", () => {
  test("avatarUrl se resuelve a URL pública en create + listAgents (no filename crudo)", async ({
    terosPage,
  }) => {
    const { privateWorkspaceId } = await getPrimaryIds(terosPage)
    const wid = privateWorkspaceId as string
    expect(wid, "private workspace resuelto").toBeTruthy()

    const created = await evalTeros(
      terosPage,
      async ({ wid }) => {
        const coreId = (await window.teros.agent.listAgents()).agents?.[0]?.coreId || "core:pw-test"
        const r = await window.teros.agent.createAgent({
          coreId,
          name: "PwAvatar",
          fullName: `Pw Avatar ${Date.now()}`,
          role: "tester",
          intro: "avatar resolution smoke",
          avatarUrl: "luna-avatar.jpg", // bare filename, as the frontend sends it
          workspaceId: wid,
        })
        return { agentId: r.agent.agentId as string, avatarUrl: r.agent.avatarUrl as string }
      },
      { wid },
    )

    try {
      // create returns the URL already resolved (the agent.create boundary).
      expect(created.avatarUrl, "create resuelve avatarUrl a URL absoluta").toMatch(ABS_URL)
      expect(created.avatarUrl, "termina en el filename servido").toMatch(/\/luna-avatar\.jpg$/)

      // listAgents (the agent.list boundary) returns it just as resolved.
      const listed = await evalTeros(
        terosPage,
        async ({ wid, id }) =>
          (await window.teros.agent.listAgents(wid)).agents.find((a) => a.agentId === id)?.avatarUrl,
        { wid, id: created.agentId },
      )
      expect(listed, "listAgents devuelve avatarUrl resuelto, no bare").toMatch(ABS_URL)
    } finally {
      await evalTeros(
        terosPage,
        (id) => window.teros.agent.deleteAgent(id).catch(() => null),
        created.agentId,
      )
    }
  })

  test("subir un GIF como avatar: se acepta, persiste resuelto y se sirve como image/gif", async ({
    terosPage,
  }) => {
    const { privateWorkspaceId } = await getPrimaryIds(terosPage)
    const wid = privateWorkspaceId as string
    expect(wid).toBeTruthy()

    const agentId = await evalTeros(
      terosPage,
      async ({ wid }) => {
        const coreId = (await window.teros.agent.listAgents()).agents?.[0]?.coreId || "core:pw-test"
        return (
          await window.teros.agent.createAgent({
            coreId,
            name: "PwGif",
            fullName: `Pw Gif ${Date.now()}`,
            role: "tester",
            intro: "gif upload smoke",
            workspaceId: wid,
          })
        ).agent.agentId as string
      },
      { wid },
    )

    try {
      const conn = await evalTeros(terosPage, () => ({
        token: window.teros.getSessionToken?.() ?? null,
        base: window.teros.getBackendBaseUrl?.() ?? null,
      }))
      // F2 (2026-11-03): the session token is no longer readable by JS — it lives in the
      // httpOnly teros_session cookie, which page.request shares with the browser
      // context. A Bearer header is sent only when a token is in memory.
      expect(conn.base, "backend base URL disponible").toBeTruthy()

      // Valid 1x1 GIF89a (the contract is to accept image/gif and serve it as such without
      // recompressing; the visual animation is validated by the manual smoke + render test).
      const gif = Buffer.from(
        "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
        "base64",
      )
      const up = await terosPage.request.post(`${conn.base}/api/upload/avatar/${agentId}`, {
        // Origin: the app uploads from the browser, which always sends it; state-changing
        // HTTP calls without Origin/Referer are rejected since da6826dbc (anti-CSRF).
        headers: {
          ...(conn.token ? { Authorization: `Bearer ${conn.token}` } : {}),
          Origin: new URL(CONFIG.targetUrl).origin,
        },
        multipart: {
          file: { name: "smoke-avatar.gif", mimeType: "image/gif", buffer: gif },
        },
      })
      expect(up.ok(), `upload responde 2xx (status ${up.status()})`).toBe(true)
      const body = (await up.json()) as { success?: boolean; url?: string }
      expect(body.success, "respuesta success").toBe(true)
      // The uploaded avatar is a platform object (OBJ-REQ-4): the URL is the object's.
      expect(body.url, "url devuelta: la del object").toMatch(
        /^https?:\/\/.+\/objects\/obj_[a-f0-9]{16}$/,
      )

      // Persists resolved at the read boundary.
      const listed = await evalTeros(
        terosPage,
        async ({ wid, id }) =>
          (await window.teros.agent.listAgents(wid)).agents.find((a) => a.agentId === id)?.avatarUrl,
        { wid, id: agentId },
      )
      expect(listed, "avatarUrl persiste resuelto a la URL del object").toMatch(
        /^https?:\/\/.+\/objects\/obj_[a-f0-9]{16}$/,
      )

      // The object is served as image/gif (not octet-stream, not 404).
      // GET against the REAL backend (conn.base) using only the path: the resolved URL
      // carries the backend's public URL, which may point to a host the
      // runner cannot reach (in CI STATIC_BASE_URL=:3000 ≠ the backend port → ECONNREFUSED).
      const servedUrl = `${conn.base}${new URL(listed as string).pathname}`
      const served = await terosPage.request.get(servedUrl)
      expect(served.status(), "el avatar GIF se sirve").toBe(200)
      expect(
        served.headers()["content-type"],
        "content-type image/gif (formato animado preservado)",
      ).toContain("image/gif")
    } finally {
      await evalTeros(
        terosPage,
        (id) => window.teros.agent.deleteAgent(id).catch(() => null),
        agentId,
      )
    }
  })
})
