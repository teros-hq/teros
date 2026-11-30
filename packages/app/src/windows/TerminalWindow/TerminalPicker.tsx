import type { MemberRole } from "@teros/shared"
import { useTilingStore } from "../../store/tilingStore"
import { SessionsList } from "./SessionsList"
import { goToWindow, type TerminalSession } from "./terminalSessions"
import { nextWindowProps, pickerTarget, type SessionGroup } from "./terminalWindowModel"

interface Props {
  windowId: string
  workspaceId: string
  groups: SessionGroup[]
  me?: string
  role?: MemberRole
  touch?: boolean
  onEnd: (session: TerminalSession) => void
}

export function TerminalPicker({ windowId, workspaceId, groups, me, role, touch, onEnd }: Props) {
  const tiling = () => useTilingStore.getState()
  return (
    <SessionsList
      newFirst
      groups={groups}
      currentId={null}
      me={me}
      role={role}
      touch={touch}
      onPick={(terminalId) => {
        const target = pickerTarget(tiling().windows, windowId, terminalId)
        if ("focus" in target) {
          goToWindow(target.focus)
          tiling().closeWindow(windowId)
        } else tiling().updateWindowProps(windowId, { terminalId: target.attach })
      }}
      onNew={() => {
        const props = nextWindowProps({}, workspaceId)
        if (props) tiling().updateWindowProps(windowId, props)
      }}
      onEnd={onEnd}
      onClose={() => tiling().closeWindow(windowId)}
    />
  )
}
