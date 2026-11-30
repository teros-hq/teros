/**
 * AgentsWidget — the rail widget of a pinned Agents window: the agents of the
 * workspace as the Agents section of navbar v1 lists them, with the same rows
 * and actions. Live: the navbar store is kept current by the realtime sync.
 *
 * @spec NAV-REQ-22
 */
import { useMemo } from "react"
import { View } from "react-native"
import type { WindowWidgetProps } from "../../services/windowRegistry"
import { useNavbarStore } from "../../store/navbarStore"
import { AgentRows } from "../../components/navbar/sectionRows"
import type { AgentsListWindowProps } from "./definition"

/** @spec NAV-REQ-22 */
export function AgentsWidget({ props, workspaceId }: WindowWidgetProps<AgentsListWindowProps>) {
  const agents = useNavbarStore((s) => s.agents)
  const ws = props.workspaceId ?? workspaceId
  const workspaceAgents = useMemo(
    () => agents.filter((agent) => agent.workspaceId && agent.workspaceId === ws),
    [agents, ws],
  )
  return (
    <View testID="widget-agents">
      <AgentRows agents={workspaceAgents} />
    </View>
  )
}
