import type React from "react"
import { createContext, useContext } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { floatsSupported } from "../../../../store/tilingFloats"
import { useWorkspaceStore } from "../../../../store/workspaceStore"
import { useTerminalSessions } from "../../../../windows/TerminalWindow/terminalSessions"
import { openTerminalNeed } from "../../../needsYou/openTerminalNeed"
import { ChipBtn } from "../../../ui/ds"
import { DefaultToolCallRenderer } from "../../DefaultToolCallRenderer"
import type { ToolCallRendererProps } from "../../types"
import { sessionOfToolCall } from "./needsYou"

export const TerminalOpenContext = createContext<{ workspaceId?: string; onOpen?: () => void } | null>(null)

function OpenSession({ terminalId }: { terminalId: string }) {
  const { t } = useTranslation()
  const place = useContext(TerminalOpenContext)
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const workspaceId = place?.workspaceId ?? activeWorkspaceId
  const { sessions } = useTerminalSessions(workspaceId)
  if (!sessions.some((s) => s.terminalId === terminalId)) return null
  const open = (mode?: "float") => {
    place?.onOpen?.()
    void openTerminalNeed(workspaceId, terminalId, mode)
  }
  return (
    <View style={{ flexDirection: "row", gap: 6, marginTop: 6 }}>
      <ChipBtn
        testID="terminal-call-open"
        icon="arrow-square-out"
        onPress={() => open()}
      >
        {t("terminal.chat.open", { defaultValue: "Open" })}
      </ChipBtn>
      {floatsSupported() ? (
        <ChipBtn
          testID="terminal-call-float"
          icon="picture-in-picture"
          accessibilityLabel={t("terminal.chat.floatTitle", {
            defaultValue: "Open it floating over what you are doing",
          })}
          onPress={() => open("float")}
        >
          {t("terminal.chat.float", { defaultValue: "Float" })}
        </ChipBtn>
      ) : null}
    </View>
  )
}

export function TerminalToolCallRenderer(props: ToolCallRendererProps): React.ReactNode {
  const terminalId = sessionOfToolCall(props)
  return (
    <>
      <DefaultToolCallRenderer {...props} />
      {terminalId ? <OpenSession terminalId={terminalId} /> : null}
    </>
  )
}

export default TerminalToolCallRenderer
