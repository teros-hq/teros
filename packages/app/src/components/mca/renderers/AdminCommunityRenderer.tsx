/**
 * mca.teros.admin.community — Tool Call Renderer
 *
 * `show-setup-row-form` shows a Setup row in the chat as the Setup window shows it:
 * the same row and form components, reading the live Setup state and saving with
 * `setup.save` from this client. A secret typed here goes from the person's client
 * to the backend; it never reaches the app, the agent or the conversation.
 *
 * Every other tool of the app uses the default renderer.
 *
 * @spec CADM-REQ-6 CADM-NFR-1
 */

import { useEffect, useMemo } from "react"
import { useTranslation } from "react-i18next"
import { Text } from "tamagui"
import { useSetupStore } from "../../../store/setupStore"
import { SetupRowBody } from "../../../windows/SetupWindow/SetupRowBody"
import { RequirementRow } from "../../setup/RequirementList"
import { requirementTitle } from "../../setup/requirementText"
import { DefaultToolCallRenderer } from "../DefaultToolCallRenderer"
import { ErrorBlock, getShortToolName, parseOutput, ToolCallCard } from "../primitives"
import type { ToolCallRendererProps } from "../types"
import { withPermissionSupport } from "../withPermissionSupport"
import { isSetupAssistTool, SetupAssistRenderer } from "./AdminCommunitySetupAssist"

interface ShowSetupRowFormOutput {
  id?: string
  title?: string
}

function ShowSetupRowFormRendererBase(props: ToolCallRendererProps) {
  const { t } = useTranslation()
  const { status, output, error, input, appIcon } = props
  const parsed = output
    ? (parseOutput<ShowSetupRowFormOutput>(output) as ShowSetupRowFormOutput | null)
    : null
  const rowId = parsed?.id ?? (input?.id as string | undefined)
  const setupStatus = useSetupStore((s) => s.status)
  const refresh = useSetupStore((s) => s.refresh)

  useEffect(() => {
    if (status === "completed" && rowId) void refresh()
  }, [status, rowId, refresh])

  const row = useMemo(
    () => setupStatus?.requirements.find((r) => r.id === rowId && r.kind === "feature"),
    [setupStatus, rowId],
  )
  const title = row ? requirementTitle(t, row) : (parsed?.title ?? rowId ?? "")
  const description = title ? `${t("setup.title")} · ${title}` : t("setup.title")

  return (
    <ToolCallCard status={status} description={description} iconUri={appIcon} defaultExpanded>
      {status === "failed" && error ? <ErrorBlock error={error} /> : null}
      {status === "completed" && row ? (
        <RequirementRow
          item={row}
          expanded
          body={<SetupRowBody item={row} onSaved={() => void refresh()} />}
        />
      ) : null}
      {status === "completed" && !row && setupStatus ? (
        <Text testID="admin-community-row-missing">
          {t("setup.loadFailed", { message: rowId ?? "" })}
        </Text>
      ) : null}
    </ToolCallCard>
  )
}

const ShowSetupRowFormRenderer = withPermissionSupport(ShowSetupRowFormRendererBase)

/** @spec CADM-REQ-6 */
export function AdminCommunityToolCallRenderer(props: ToolCallRendererProps) {
  if (getShortToolName(props.toolName) === "show-setup-row-form")
    return <ShowSetupRowFormRenderer {...props} />
  if (isSetupAssistTool(props)) return <SetupAssistRenderer {...props} />
  return <DefaultToolCallRenderer {...props} />
}

export default AdminCommunityToolCallRenderer
