/**
 * Render test for the Teros Admin (community) renderer: `show-setup-row-form` shows the
 * live Setup row with the Setup window's own row body (which saves with `setup.save`
 * from this client), not anything carried by the tool result.
 */

import { Text } from "tamagui"
import { describe, expect, it, vi } from "vitest"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import type { ToolCallRendererProps } from "../types"

const refresh = vi.fn(async () => null)
const status = {
  edition: "self-hosted",
  isAdmin: true,
  summary: { ready: 0, total: 1, pendingRecommended: 0 },
  capabilities: {},
  requirements: [
    {
      id: "email",
      kind: "feature",
      title: "Email",
      level: "recommended",
      who: "admin",
      state: "missing",
      source: "none",
      editable: true,
      fields: [
        {
          key: "resendApiKey",
          label: "Resend API key",
          secret: true,
          required: true,
          isSet: false,
        },
      ],
    },
  ],
}

vi.mock("../../../store/setupStore", () => ({
  useSetupStore: (pick: (s: unknown) => unknown) => pick({ status, refresh }),
}))
vi.mock("../../../windows/SetupWindow/SetupRowBody", () => ({
  SetupRowBody: ({ item }: { item: { id: string } }) => (
    <Text testID="setup-row-body">{`body:${item.id}`}</Text>
  ),
}))

const { AdminCommunityToolCallRenderer } = await import("./AdminCommunityRenderer")

function renderTool(props: Partial<ToolCallRendererProps>) {
  return renderWithTamagui(
    <AdminCommunityToolCallRenderer
      toolCallId="tc1"
      toolName={props.toolName ?? "teros-admin_show-setup-row-form"}
      status={props.status ?? "completed"}
      {...props}
    />,
  )
}

describe("AdminCommunityRenderer", () => {
  it("[CADM-AC-6] shows the live Setup row with the Setup row body and refreshes the Setup state", () => {
    const { getByTestId } = renderTool({
      output: JSON.stringify({
        shown: true,
        id: "email",
        title: "Email",
        secrets: [{ key: "resendApiKey", isSet: false }],
      }),
      input: { id: "email" },
    })
    expect(getByTestId("setup-row-body").textContent).toBe("body:email")
    expect(refresh).toHaveBeenCalled()
  })

  it("does not show a form before the tool has run", () => {
    const { queryByTestId } = renderTool({ status: "running", input: { id: "email" } })
    expect(queryByTestId("setup-row-body")).toBeNull()
  })
})
