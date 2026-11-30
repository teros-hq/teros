import { useMemo } from "react"
import { ToolCallBlock } from "../chat/bubbles/ToolCallBlock"
import { TerminalOpenContext } from "../mca/renderers/terminal/TerminalRenderer"
import { fallbackQuestion, useScreenQuestion } from "./screenQuestion"
import { type TerminalNeed, terminalNeedToToolCall } from "./terminalNeeds"

interface Props {
  need: TerminalNeed
  onOpen?: () => void
}

export function TerminalNeedRow({ need, onOpen }: Props) {
  const asked = useScreenQuestion(need.session)
  const question = need.kind === "blocked" ? (asked ?? fallbackQuestion(need.session)) : null
  const tool = useMemo(() => terminalNeedToToolCall(need, question), [need, question])
  const open = useMemo(() => ({ workspaceId: need.workspaceId, onOpen }), [need.workspaceId, onOpen])
  return (
    <TerminalOpenContext.Provider value={open}>
      <ToolCallBlock tool={tool} />
    </TerminalOpenContext.Provider>
  )
}
