/**
 * Today (TASKW-REQ-5): the by-day view as it was (plan of the day, overdue,
 * the unplanned tray, day navigation), then Team now — each agent of the
 * workspace with what it is working on, or Free. The autoplay chip and its
 * panel (TODOAP-REQ-34) live in this view and in no other.
 */
import React, { useCallback, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { type LayoutChangeEvent, Pressable, View, type ViewStyle } from "react-native"
import { AutoplayChip, AutoplayPanelHost } from "../autoplay/AutoplayPanel"
import { DayView } from "../day/DayView"
import { useAppSlice } from "../data/todoStore"
import { usePeople } from "../data/usePeople"
import { PersonAvatar } from "../node/AssignChip"
import { Dot, Eyebrow, Tx } from "../ui/kit"
import { web } from "../ui/todoFx"
import { useTd } from "../ui/tokens"
import { teamNow } from "./viewsModel"

interface Props {
  appId: string
  workspaceId: string | null
  windowId?: string
  phone: boolean
  width: number
  onError: (message: string) => void
  onOpenTask: (id: string, pin: boolean) => void
}

/** @spec TASKW-REQ-5 */
export function TodayView({ appId, workspaceId, windowId, phone, width, onError, onOpenTask }: Props) {
  const [headerBottom, setHeaderBottom] = useState(0)
  const onHeaderLayout = useCallback((e: LayoutChangeEvent) => setHeaderBottom(e.nativeEvent.layout.y + e.nativeEvent.layout.height), [])
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View
        testID="tasks-today-header"
        onLayout={onHeaderLayout}
        style={{ flexDirection: "row", justifyContent: "flex-end", paddingTop: 10, paddingHorizontal: 14 }}
      >
        <AutoplayChip appId={appId} workspaceId={workspaceId} windowId={windowId} compact={phone || (width > 0 && width < 440)} />
      </View>
      <View style={{ flex: 1, minHeight: 0, width: "100%", maxWidth: phone ? undefined : 760, alignSelf: "center" }}>
        <DayView
          appId={appId}
          workspaceId={workspaceId}
          windowId={windowId}
          phone={phone}
          narrow={width > 0 && width < 380}
          onError={onError}
          onOpenTask={onOpenTask}
          footer={<TeamNow appId={appId} workspaceId={workspaceId} onOpenTask={(id) => onOpenTask(id, false)} />}
        />
      </View>
      <AutoplayPanelHost appId={appId} workspaceId={workspaceId} windowId={windowId} top={headerBottom} onError={onError} />
    </View>
  )
}

/**
 * Each agent of the workspace with the tasks it is working on (a chip each,
 * choosing one opens it), or Free. No controls (approved mock).
 * @spec TASKW-REQ-5
 */
export function TeamNow({ appId, workspaceId, onOpenTask }: { appId: string; workspaceId: string | null; onOpenTask: (id: string) => void }) {
  const td = useTd()
  const { t } = useTranslation()
  const index = useAppSlice(appId, (s) => s.index)
  const { people } = usePeople(workspaceId)
  const agents = useMemo(() => people.filter((p) => p.kind === "agent"), [people])
  const team = useMemo(() => teamNow(index, agents), [index, agents])
  return (
    <View testID="tasks-team-now">
      <Eyebrow>{t("tasks.today.teamNow")}</Eyebrow>
      {team.map((m) => (
        <View key={m.id} testID={`team-now-${m.id}`} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6, paddingHorizontal: 4, minWidth: 0 }}>
          <PersonAvatar person={{ kind: "agent", id: m.id, name: m.name, avatarUrl: m.avatarUrl }} size={20} />
          <Tx s={13.5} lh={18} c={td.text} lines={1} style={{ flexShrink: 0, maxWidth: "35%" }}>
            {m.name}
          </Tx>
          <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 6, minWidth: 0 }}>
            {m.working.length === 0 ? (
              <Pill>
                <Tx s={12} lh={14} c={td.text2}>
                  {t("tasks.today.free")}
                </Tx>
              </Pill>
            ) : (
              m.working.map((n) => (
                <Pressable
                  key={n.nodeId}
                  accessibilityRole="button"
                  onPress={() => onOpenTask(n.nodeId)}
                  style={({ hovered }: any) => [
                    { flexDirection: "row", alignItems: "center", gap: 6, height: 22, paddingHorizontal: 8, borderRadius: 100, backgroundColor: hovered ? td.controlBg : td.wash2, maxWidth: 260 },
                    web({ cursor: "pointer" }) as ViewStyle,
                  ]}
                >
                  <Dot state="working" size={6} running={n.running} />
                  <Tx s={12} lh={14} c={td.text2} lines={1}>
                    {n.text}
                  </Tx>
                </Pressable>
              ))
            )}
          </View>
        </View>
      ))}
    </View>
  )
}

function Pill({ children }: { children: React.ReactNode }) {
  const td = useTd()
  return <View style={{ height: 22, paddingHorizontal: 8, borderRadius: 100, backgroundColor: td.wash2, justifyContent: "center" }}>{children}</View>
}
