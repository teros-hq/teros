/**
 * Render tests — PostizRenderer dispatch coverage + representative content.
 *
 * Two guards:
 * 1. COVERAGE: every tool declared in the postiz tools.json (the source of
 *    truth) must render through a DEDICATED sub-renderer — not the dev-only
 *    FallbackRenderer.
 * 2. CONTENT: representative tools render their real output shape (verified
 *    against the MCA source, mcas/mca.postiz/src/tools/*.ts).
 *
 * Tool names use the RUNTIME format `postiz_<tool>` (app-name prefix + `_`).
 */

import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { fireEvent, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PermissionContext, type ToolCallRendererProps } from "../types"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import PostizToolCallRenderer, { RENDERERS } from "./PostizRenderer"

// PermissionDetail (mounted by withPermissionSupport while pending) fetches
// tool metadata via this hook — mock it like the sibling permission tests do.
const useToolDetails = vi.hoisted(() => vi.fn())
vi.mock("../../../../hooks/mca/useToolDetails", () => ({
  useToolDetails: (...args: unknown[]) => useToolDetails(...args),
  toolDetailsCache: { reset: () => {} },
}))

const here = dirname(fileURLToPath(import.meta.url))
// packages/app/src/components/mca/renderers → repo root/mcas
const TOOLS_JSON = resolve(here, "../../../../../../mcas/mca.postiz/tools.json")

interface ToolsFile {
  tools: Array<{ name: string }>
}

function toolNames(file: string): string[] {
  const parsed = JSON.parse(readFileSync(file, "utf8")) as ToolsFile
  return parsed.tools.map((t) => t.name)
}

function renderToolCall(props: Partial<ToolCallRendererProps>) {
  return renderWithTamagui(
    <PermissionContext.Provider
      value={{ onGrant: vi.fn(), onGrantAlways: vi.fn(), onDeny: vi.fn(), onDenyAlways: vi.fn() }}
    >
      <PostizToolCallRenderer
        toolCallId="tc-test"
        toolName="postiz_list-channels"
        status="completed"
        {...props}
      />
    </PermissionContext.Provider>,
  )
}

// Cards render collapsed by default (decisión de Pablo: siempre cerradas) —
// the header (role=button) toggles the body. Body-content assertions must
// expand first. jsdom: click (not press).
function expandCard() {
  fireEvent.click(screen.getByRole("button"))
}

beforeEach(() => {
  useToolDetails.mockReturnValue({ details: {}, loading: false, failed: false })
})

afterEach(() => {
  vi.restoreAllMocks()
})

// ============================================================================
// Guard 1 — dispatch coverage vs tools.json
// ============================================================================

describe("PostizRenderer — dispatch coverage vs tools.json", () => {
  it("every postiz tool has a dedicated renderer (no fallback)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const names = toolNames(TOOLS_JSON)

    expect(names.length).toBeGreaterThan(0)
    for (const name of names) {
      const { unmount } = renderToolCall({
        toolName: `postiz_${name}`,
        output: JSON.stringify({}),
      })
      unmount()
    }
    // Scoped signal: our FallbackRenderer logs when a tool misses the map.
    const fallbackWarns = warn.mock.calls.filter((call) =>
      String(call[0]).includes("[PostizRenderer]"),
    )
    expect(fallbackWarns).toEqual([])
  })

  it("every RENDERERS key exists in tools.json (no stale keys)", () => {
    const names = toolNames(TOOLS_JSON)
    for (const key of Object.keys(RENDERERS)) {
      expect(
        names.includes(key),
        `RENDERERS key \"${key}\" matches no tools.json tool — stale key after a rename?`,
      ).toBe(true)
    }
  })
})

// ============================================================================
// Guard 2 — representative content (real shapes from the MCA source)
// ============================================================================

describe("PostizRenderer — representative content", () => {
  it("list-channels renders channel rows with identifier", () => {
    renderToolCall({
      toolName: "postiz_list-channels",
      output: JSON.stringify({
        total: 2,
        channels: [
          { id: "c1", name: "Teros", identifier: "x", picture: null, disabled: false, profile: null, group: null },
          { id: "c2", name: "Teros AI", identifier: "linkedin-page", picture: null, disabled: true, profile: null, group: { id: "g1", name: "Growth" } },
        ],
      }),
    })
    expandCard()

    expect(screen.getByText("Teros")).toBeTruthy()
    expect(screen.getByText("Teros AI")).toBeTruthy()
    expect(screen.getByText(/linkedin-page/)).toBeTruthy()
    expect(screen.getByText("disabled")).toBeTruthy()
  })

  it("list-posts groups posts by day in the calendar", () => {
    renderToolCall({
      toolName: "postiz_list-posts",
      output: JSON.stringify({
        posts: [
          { id: "p1", date: "2026-12-03T10:00:00.000Z", content: "Lanzamiento de Teros 1.6", state: "schedule", integration: { name: "Teros", identifier: "x" } },
          { id: "p2", date: "2026-12-03T18:30:00.000Z", content: "Post de LinkedIn", state: "draft", integration: { name: "Teros AI", identifier: "linkedin-page" } },
          { id: "p3", date: "2026-12-05T09:00:00.000Z", content: "Día 5", state: "schedule", integration: { name: "Teros", identifier: "x" } },
        ],
      }),
    })
    expandCard()

    expect(screen.getByText(/2026-12-03/)).toBeTruthy()
    expect(screen.getByText(/2026-12-05/)).toBeTruthy()
    expect(screen.getByText("Lanzamiento de Teros 1.6")).toBeTruthy()
    expect(screen.getAllByText("schedule").length).toBe(2)
  })

  it("find-slot renders the next free slot", () => {
    renderToolCall({
      toolName: "postiz_find-slot",
      output: JSON.stringify({ date: "2026-12-02T08:20:00" }),
    })
    expandCard()

    expect(screen.getByText("2026-12-02T08:20:00")).toBeTruthy()
    expect(screen.getByText("free")).toBeTruthy()
  })

  it("media-status renders the processing state badge", () => {
    renderToolCall({
      toolName: "postiz_media-status",
      input: { id: "m1" },
      output: JSON.stringify({ status: { status: "ready" } }),
    })
    expect(screen.getByText("ready")).toBeTruthy()
  })

  it("get-integration-settings renders rules and max length", () => {
    renderToolCall({
      toolName: "postiz_get-integration-settings",
      input: { integrationId: "cmwtcuwxw06jmqr07ax4uixhz" },
      output: JSON.stringify({
        rules: "max 4 images · 1 video · links removed",
        maxLength: 280,
        settings: {},
        tools: [],
      }),
    })
    expandCard()

    expect(screen.getByText("280")).toBeTruthy()
    expect(screen.getByText("max 4 images · 1 video · links removed")).toBeTruthy()
  })

  it("failed tool calls render the enriched error block", () => {
    renderToolCall({
      toolName: "postiz_list-media",
      status: "failed",
      error: "[BAD_REQUEST] page must not be less than 1",
    })
    expandCard()

    expect(screen.getByText(/bad request/i)).toBeTruthy()
    expect(screen.getByText(/page must not be less than 1/i)).toBeTruthy()
    expect(screen.getByText(/Check the tool parameters/i)).toBeTruthy()
  })
})
