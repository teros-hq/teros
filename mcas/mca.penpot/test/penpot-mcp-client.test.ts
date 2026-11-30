/**
 * Transport tests for mca.penpot, driven by a scripted fetch stub.
 *
 * These cover the behaviour that cannot be exercised against the real Penpot
 * server from CI: SSE parsing, stateless vs session-issuing servers, the
 * single re-init-and-retry on a dead session, the PLUGIN_NOT_CONNECTED mapping,
 * timeouts and token redaction.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import type { ToolContext } from "@teros/mca-sdk"
import { PenpotError } from "../src/lib/errors"
import {
  _resetMcpSessionForTests,
  _resetToolsCacheForTests,
  _setMcpSessionForTests,
  classifyToolFailure,
  composeMcpUrl,
  DEFAULT_TOOL_TIMEOUT_MS,
  mcpCallTool,
  mcpCredentialsFromSecrets,
  mcpInitialize,
  mcpListTools,
  parseSseMessages,
  PLUGIN_HINT,
  redact,
  tokenFingerprint,
} from "../src/lib/penpot-mcp-client"
import { penpotExportShapeTool } from "../src/tools/export-shape"

const TOKEN = "test-token-abcdef"
const creds = () => mcpCredentialsFromSecrets({ PENPOT_MCP_TOKEN: TOKEN })

/** Build an SSE response the way Penpot sends it. */
function sse(payloads: unknown[], init: ResponseInit = {}): Response {
  const body = payloads.map((p) => `event: message\ndata: ${JSON.stringify(p)}\n\n`).join("")
  return new Response(body, {
    status: 200,
    ...init,
    headers: { "content-type": "text/event-stream", ...(init.headers ?? {}) },
  })
}

const initResult = {
  jsonrpc: "2.0",
  id: 0,
  result: {
    protocolVersion: "2025-03-26",
    capabilities: { tools: { listChanged: true } },
    serverInfo: { name: "penpot", version: "1.0.0" },
    instructions: "Read the high level overview first.",
  },
}

beforeEach(() => {
  _resetMcpSessionForTests()
  _resetToolsCacheForTests()
})

describe("URL composition", () => {
  test("appends userToken to the default endpoint", () => {
    const url = composeMcpUrl("https://design.penpot.app/mcp/stream", TOKEN)
    expect(new URL(url).searchParams.get("userToken")).toBe(TOKEN)
    expect(new URL(url).pathname).toBe("/mcp/stream")
  })

  test("does not duplicate userToken when the pasted URL already has one", () => {
    const pasted = `https://penpot.example.com/mcp/stream?userToken=${TOKEN}`
    const url = composeMcpUrl(pasted, TOKEN)
    expect(url.split("userToken=").length - 1).toBe(1)
    expect(new URL(url).searchParams.get("userToken")).toBe(TOKEN)
  })

  test("keeps extra query parameters intact", () => {
    const url = composeMcpUrl("https://penpot.example.com/mcp/stream?foo=bar", TOKEN)
    const parsed = new URL(url)
    expect(parsed.searchParams.get("foo")).toBe("bar")
    expect(parsed.searchParams.get("userToken")).toBe(TOKEN)
  })

  test("rejects a non-http(s) URL", () => {
    expect(() => composeMcpUrl("ftp://penpot/mcp", TOKEN)).toThrow(PenpotError)
  })
})

describe("credentials", () => {
  test("missing token is AUTH_REQUIRED with the exact fix", () => {
    try {
      mcpCredentialsFromSecrets({})
      throw new Error("should have thrown")
    } catch (err) {
      expect(err).toBeInstanceOf(PenpotError)
      const e = err as PenpotError
      expect(e.code).toBe("AUTH_REQUIRED")
      expect(e.hint).toContain("Integrations")
    }
  })

  test("PENPOT_MCP_URL overrides the hosted endpoint", () => {
    const c = mcpCredentialsFromSecrets({
      PENPOT_MCP_TOKEN: TOKEN,
      PENPOT_MCP_URL: "http://localhost:4401/mcp",
    })
    expect(c.customUrl).toBe(true)
    expect(c.url).toContain("localhost:4401")
    expect(c.url).toContain(`userToken=${TOKEN}`)
  })
})

describe("token hygiene", () => {
  test("redact removes the raw token and userToken query values", () => {
    expect(redact(`failed at https://x/mcp?userToken=${TOKEN}`, TOKEN)).not.toContain(TOKEN)
    expect(redact(`oops ${TOKEN} oops`, TOKEN)).toBe("oops *** oops")
    expect(redact("https://x/mcp?userToken=other-value")).not.toContain("other-value")
  })

  test("fingerprint never contains the token", () => {
    const fp = tokenFingerprint(TOKEN)
    expect(fp).not.toContain(TOKEN)
    expect(fp.startsWith(`len${TOKEN.length}:`)).toBe(true)
  })
})

describe("SSE parsing", () => {
  test("extracts data payloads and ignores keepalives", () => {
    const body =
      'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n: keepalive\n\nevent: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n\n'
    const messages = parseSseMessages(body)
    expect(messages.map((m) => m.id)).toEqual([1, 2])
  })

  test("joins multi-line data into one payload", () => {
    const body = 'data: {"a":\ndata: 1}\n\n'
    const [only] = parseSseMessages(body)
    expect(only?.id).toBeUndefined()
    expect(JSON.stringify(only)).toBe(JSON.stringify({ a: 1 }))
  })
})

describe("initialize", () => {
  test("stateless server: no session header is accepted", async () => {
    const fetchImpl = async () => sse([{ ...initResult, result: initResult.result, id: 1 }])
    const res = await mcpInitialize(creds(), { fetchImpl })
    expect(res.sessionId).toBeNull()
    expect(res.serverInfo.name).toBe("penpot")
    expect(res.instructions).toContain("overview")
  })

  test("session-issuing server: mcp-session-id is captured", async () => {
    let call = 0
    const fetchImpl = async (_url: string | URL, init?: RequestInit) => {
      call++
      if (call === 1) {
        return sse([{ ...initResult, id: 1 }], { headers: { "mcp-session-id": "sess-1" } })
      }
      // notifications/initialized → 202 empty
      expect((init?.headers as Record<string, string>)["mcp-session-id"]).toBe("sess-1")
      return new Response(null, { status: 202 })
    }
    const res = await mcpInitialize(creds(), { fetchImpl })
    expect(res.sessionId).toBe("sess-1")
  })

  test("a failing notifications/initialized does not break the session", async () => {
    let call = 0
    const fetchImpl = async () => {
      call++
      if (call === 1) return sse([{ ...initResult, id: 1 }], { headers: { "mcp-session-id": "s" } })
      return new Response("boom", { status: 500 })
    }
    const res = await mcpInitialize(creds(), { fetchImpl })
    expect(res.sessionId).toBe("s")
  })

  test("HTTP 403 → AUTH_INVALID", async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify({ error: { code: -32001, message: "Invalid MCP token" } }), {
        status: 403,
        headers: { "content-type": "application/json" },
      })
    try {
      await mcpInitialize(creds(), { fetchImpl })
      throw new Error("should have thrown")
    } catch (err) {
      expect((err as PenpotError).code).toBe("AUTH_INVALID")
    }
  })

  test("timeout → TIMEOUT with a 120s+-aware message", async () => {
    const fetchImpl = (_url: string | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("aborted")
          err.name = "AbortError"
          reject(err)
        })
      })
    try {
      await mcpInitialize(creds(), { fetchImpl, timeoutMs: 20 })
      throw new Error("should have thrown")
    } catch (err) {
      expect((err as PenpotError).code).toBe("TIMEOUT")
    }
  })
})

describe("tools/list", () => {
  test("parses the tool array", async () => {
    const fetchImpl = async () =>
      sse([
        {
          jsonrpc: "2.0",
          id: 1,
          result: {
            tools: [
              { name: "execute_code", inputSchema: { type: "object" } },
              { name: "high_level_overview" },
            ],
          },
        },
      ])
    const { tools } = await mcpListTools(creds(), { fetchImpl })
    expect(tools.map((t) => t.name)).toEqual(["execute_code", "high_level_overview"])
  })
})

describe("dead session recovery", () => {
  test('HTTP 400 "Server not initialized" → one re-init then retry succeeds', async () => {
    // The local Penpot server answers 400/-32000 for an unknown session id.
    _setMcpSessionForTests(
      "stale-session",
      `${composeMcpUrl("https://design.penpot.app/mcp/stream", TOKEN)}|${tokenFingerprint(TOKEN)}`,
    )

    const seen: Array<{ method: string; session?: string }> = []
    const fetchImpl = async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { method: string; id?: number }
      const session = (init?.headers as Record<string, string>)["mcp-session-id"]
      seen.push({ method: body.method, ...(session ? { session } : {}) })

      if (body.method === "initialize") {
        return sse([{ ...initResult, id: body.id }], {
          headers: { "mcp-session-id": "fresh-session" },
        })
      }
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 })

      // First tools/call carries the stale session → 400 Server not initialized.
      if (session === "stale-session") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32000, message: "Bad Request: Server not initialized" },
            id: null,
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        )
      }
      return sse([
        { jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "recovered" }] } },
      ])
    }

    // The stale session was injected with the *default* endpoint key, so no
    // re-initialize is triggered up front; the call goes out with the stale id.
    const res = await mcpCallTool("high_level_overview", {}, creds(), { fetchImpl })
    expect(res.text).toBe("recovered")
    const methods = seen.map((s) => s.method)
    expect(methods.filter((m) => m === "initialize").length).toBe(1)
    expect(methods.filter((m) => m === "tools/call").length).toBe(2)
  })

  test("HTTP 404 -32001 session not found → re-init + retry", async () => {
    let call = 0
    const fetchImpl = async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { method: string; id?: number }
      if (body.method === "initialize") {
        call++
        return sse([{ ...initResult, id: body.id }], { headers: { "mcp-session-id": `s-${call}` } })
      }
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
      if (call === 1) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32001, message: "Session not found" },
            id: null,
          }),
          { status: 404, headers: { "content-type": "application/json" } },
        )
      }
      return sse([
        { jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "ok" }] } },
      ])
    }

    const res = await mcpCallTool("high_level_overview", {}, creds(), { fetchImpl })
    expect(res.text).toBe("ok")
    expect(call).toBe(2)
  })
})

describe("tool failure classification", () => {
  test("PLUGIN_NOT_CONNECTED → both messages carry the actionable hint", async () => {
    const messages = [
      "Tool execution failed: Error: No Penpot plugin instances are currently connected. Please ensure the plugin is running and connected.",
      "Tool execution failed: Error: No Penpot instance connected for user token. Please ensure that Penpot is connected and that the MCP client connection is using the correct token.",
    ]
    for (const m of messages) {
      const err = classifyToolFailure(m, "execute_code")
      expect(err.code).toBe("PLUGIN_NOT_CONNECTED")
      expect(err.hint).toContain("MCP Server")
      // A background tab reports this on the first call after going idle even
      // though the plugin is connected — the hint must say to retry once.
      expect(err.hint).toContain("Retry the call ONCE")
      expect(err.hint).toContain(PLUGIN_HINT)
    }
  })

  test("frozen-tab wording maps to PLUGIN_NOT_CONNECTED with the retry-then-keep-awake fix", () => {
    // Observed live: the first call after an idle tab fails this way and the
    // very next call succeeds, so a single retry comes before the keep-awake ask.
    const err = classifyToolFailure(
      "Tool execution failed: Error: The Penpot tab appears to be suspended",
      "x",
    )
    expect(err.code).toBe("PLUGIN_NOT_CONNECTED")
    expect(err.hint).toContain("Retry the call ONCE")
    expect(err.hint).toContain("foreground")
    expect(err.hint?.indexOf("Retry the call ONCE")).toBeLessThan(
      err.hint?.indexOf("foreground") ?? -1,
    )
  })

  test("upstream timeout maps to TIMEOUT", () => {
    const err = classifyToolFailure(
      "Tool execution failed: Error: The task timed out after 120 seconds",
      "x",
    )
    expect(err.code).toBe("TIMEOUT")
  })

  test("unknown API type maps to NOT_FOUND with the overview pointer", () => {
    const err = classifyToolFailure(
      'Tool execution failed: Error: API type "Nope" not found',
      "penpot_api_info",
    )
    expect(err.code).toBe("NOT_FOUND")
    expect(err.hint).toContain("penpot-overview")
  })

  test('the raw "Tool execution failed" text never reaches the caller as success', async () => {
    const fetchImpl = async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { method: string; id?: number }
      if (body.method === "initialize") return sse([{ ...initResult, id: body.id }])
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
      return sse([
        {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            content: [
              {
                type: "text",
                text: "Tool execution failed: Error: No Penpot instance connected for user token. ",
              },
            ],
          },
        },
      ])
    }
    try {
      await mcpCallTool("execute_code", { code: "return 1" }, creds(), { fetchImpl })
      throw new Error("should have thrown")
    } catch (err) {
      expect(err).toBeInstanceOf(PenpotError)
      expect((err as PenpotError).code).toBe("PLUGIN_NOT_CONNECTED")
    }
  })

  test('an upstream -32602 "Tool X not found" maps to NOT_SUPPORTED', async () => {
    const fetchImpl = async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { method: string; id?: number }
      if (body.method === "initialize") return sse([{ ...initResult, id: body.id }])
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
      return sse([
        {
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32602, message: "Tool import_image not found" },
        },
      ])
    }
    try {
      await mcpCallTool("import_image", {}, creds(), { fetchImpl })
      throw new Error("should have thrown")
    } catch (err) {
      expect((err as PenpotError).code).toBe("NOT_SUPPORTED")
    }
  })
})

describe("timeout defaults", () => {
  test("tool calls default well above the upstream 120s budget", () => {
    expect(DEFAULT_TOOL_TIMEOUT_MS).toBeGreaterThan(120_000)
  })
})

describe("success path — real wire formats, captured live 2026-11-16", () => {
  /**
   * The literal `tools/call` result the hosted Penpot MCP server sends back for
   * `execute_code` returning `"Page 1"`. Note the two nesting levels: the
   * JSON-RPC envelope wraps a single `text` content item whose text is ITSELF a
   * JSON document with `result` (the plugin's return value) and `log` (console
   * output, a STRING — not an array).
   */
  const EXECUTE_CODE_WIRE = String.raw`{"result":{"content":[{"type":"text","text":"{\n  \"result\": \"Page 1\",\n  \"log\": \"\"\n}"}]},"jsonrpc":"2.0","id":99}`

  test("execute_code: the outer JSON-RPC envelope never reaches the agent", async () => {
    const wire = JSON.parse(EXECUTE_CODE_WIRE) as {
      result: { content: Array<{ type: string; text: string }> }
    }
    const fetchImpl = async () =>
      sse([{ jsonrpc: "2.0", id: 99, result: wire.result }])

    const res = await mcpCallTool("execute_code", { code: 'return "Page 1"' }, creds(), {
      fetchImpl,
    })

    // What the agent sees is the plugin's own document, not the MCP frame.
    expect(res.text).toBe('{\n  "result": "Page 1",\n  "log": ""\n}')
    expect(res.text).not.toContain("jsonrpc")
    expect(res.text).not.toContain('"content"')
    expect(res.content).toHaveLength(1)
    expect(res.content[0]?.type).toBe("text")

    // `log` is a string upstream; nothing may turn it into an array.
    const payload = JSON.parse(res.text) as { result: unknown; log: unknown }
    expect(payload.result).toBe("Page 1")
    expect(typeof payload.log).toBe("string")
    expect(payload.log).toBe("")
  })

  test("execute_code: structured results survive the trip as objects", async () => {
    // Same envelope shape, real structured payload (the live read call returned
    // exactly this kind of document: file, activePage, pages, rootStructure).
    const pluginReturn = {
      file: "Nuevo Archivo 1",
      activePage: "Page 1",
      pages: ["Page 1"],
      rootStructure: { id: "00000000-0000-0000-0000-000000000000", children: [] },
    }
    const fetchImpl = async () =>
      sse([
        {
          jsonrpc: "2.0",
          id: 7,
          result: {
            content: [
              { type: "text", text: JSON.stringify({ result: pluginReturn, log: "" }, null, 2) },
            ],
          },
        },
      ])

    const res = await mcpCallTool("execute_code", {}, creds(), { fetchImpl })
    const payload = JSON.parse(res.text) as { result: typeof pluginReturn; log: string }
    expect(payload.result.file).toBe("Nuevo Archivo 1")
    expect(payload.result.pages).toEqual(["Page 1"])
    expect(payload.log).toBe("")
  })
})

describe("success path — penpot-export-shape result shape", () => {
  const SHAPE_ID = "4541ce41-6e3b-4c8a-9b6e-2f0a1d3c5e77"
  const OBJECT_ID = "obj_12fa5b8793d87248"
  const OBJECT_URL = `https://teros.example.com/objects/${OBJECT_ID}`
  /** 343 bytes is what the live export of the 200x100 rectangle weighed. */
  const PNG_BYTES = Buffer.alloc(343, 0x5e)

  interface PutCall {
    contentType: string
    length: number
    metadata?: Record<string, string>
  }

  function contextWithObjects(putCalls: PutCall[], putOk = true): ToolContext {
    return {
      execution: { userId: "u1", appId: "a1" },
      backend: null,
      signal: new AbortController().signal,
      getSystemSecrets: async () => ({}),
      getUserSecrets: async () => ({ PENPOT_MCP_TOKEN: TOKEN }),
      updateUserSecrets: async () => {},
      getScope: () => "u1",
      getData: async () => ({ value: null, exists: false }),
      setData: async () => ({ success: true }),
      deleteData: async () => ({ success: true, deleted: false }),
      listData: async () => ({ keys: [] }),
      objects: {
        put: async (data: Buffer, contentType: string, metadata?: Record<string, string>) => {
          putCalls.push({ contentType, length: data.length, ...(metadata ? { metadata } : {}) })
          return putOk
            ? { success: true, objectId: OBJECT_ID, url: OBJECT_URL }
            : { success: false, objectId: "", url: "", error: "storage down" }
        },
        get: async () => ({ success: false, data: null }),
        delete: async () => ({ success: true }),
        list: async () => ({ success: true, objects: [] }),
      },
    } as unknown as ToolContext
  }

  /** Serve a real PNG export the way the server does: an `image` content item. */
  function servePngExport(): void {
    globalThis.fetch = (async (_input: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        method?: string
        id?: number
        params?: { name?: string }
      }
      if (body.method === "initialize") return sse([{ ...initResult, id: body.id }])
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
      if (body.method === "tools/list") {
        return sse([
          {
            jsonrpc: "2.0",
            id: body.id,
            result: { tools: [{ name: "export_shape" }, { name: "execute_code" }] },
          },
        ])
      }
      if (body.method === "tools/call" && body.params?.name === "export_shape") {
        return sse([
          {
            jsonrpc: "2.0",
            id: body.id,
            result: {
              content: [
                {
                  type: "image",
                  data: PNG_BYTES.toString("base64"),
                  mimeType: "image/png",
                },
              ],
            },
          },
        ])
      }
      throw new Error(`unexpected MCP call: ${body.method ?? "?"}`)
    }) as typeof fetch
  }

  const originalFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  test("persists the PNG into ctx.objects and returns url + attachment", async () => {
    servePngExport()
    const putCalls: PutCall[] = []

    const out = (await penpotExportShapeTool.handler(
      { shapeId: SHAPE_ID, format: "png", mode: "shape" },
      contextWithObjects(putCalls),
    )) as {
      shapeId: string
      format: string
      mode: string
      persisted: boolean
      url: string
      objectId: string
      bytes: number
      attachments: Array<{ url: string; mime: string; filename: string }>
    }

    // The pinned payload shape (README › Verification status).
    expect(out.shapeId).toBe(SHAPE_ID)
    expect(out.format).toBe("png")
    expect(out.mode).toBe("shape")
    expect(out.persisted).toBe(true)
    expect(out.url).toBe(OBJECT_URL)
    expect(out.objectId).toBe(OBJECT_ID)
    expect(out.bytes).toBe(343)

    // The attachment is the part a refactor is most likely to drop.
    expect(out.attachments).toHaveLength(1)
    expect(out.attachments[0]).toEqual({
      url: OBJECT_URL,
      mime: "image/png",
      filename: `penpot-${SHAPE_ID}-shape.png`,
    })

    // And the bytes really went through the object store, typed and tagged.
    expect(putCalls).toHaveLength(1)
    expect(putCalls[0]?.contentType).toBe("image/png")
    expect(putCalls[0]?.length).toBe(343)
    expect(putCalls[0]?.metadata).toMatchObject({
      source: "penpot",
      shapeId: SHAPE_ID,
      format: "png",
      mode: "shape",
      bytes: "343",
    })
  })

  test("a failing object store does not throw the pixels away", async () => {
    servePngExport()
    const putCalls: PutCall[] = []

    const out = (await penpotExportShapeTool.handler(
      { shapeId: SHAPE_ID },
      contextWithObjects(putCalls, false),
    )) as { persisted: boolean; warning: string; bytes?: number }

    expect(out.persisted).toBe(false)
    expect(out.warning).toContain("343 bytes")
    expect(out.warning).toContain("storage down")
  })

  test('exporting "page" on an empty page is UPSTREAM_ERROR, not a client guess', () => {
    // Literal upstream failure observed live: Penpot itself times out waiting
    // for a #screenshot-* node that is a hidden 0.01x0.01 svg (empty page).
    const err = classifyToolFailure(
      'Tool execution failed: Error: {:type :server-error, :hint "locator.waitFor: Timeout 10000ms exceeded ... #screenshot-<root id> ... hidden <svg width=0.01 height=0.01>", :status 500}',
      "export_shape",
    )
    expect(err.code).toBe("UPSTREAM_ERROR")
    expect(err.hint).toContain("penpot-overview")
  })
})
