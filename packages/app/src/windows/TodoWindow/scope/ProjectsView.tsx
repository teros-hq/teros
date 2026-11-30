/**
 * Projects (TASKW-REQ-6): one card per project of the workspace that is not
 * archived, nested ones included — name, description, a bar of its tasks
 * per state, the share done and the blocked tasks — and the archived ones
 * in a closed group at the end. A card changes the scope to its project;
 * "New project" creates a project node at the root of the tree.
 */
import React, { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Pressable, ScrollView, View, type ViewStyle } from "react-native"
import { Ph } from "../../../components/ui/ds"
import { createProject, subscribeProjects, useAppSlice } from "../data/todoStore"
import { Btn, Field, Tx } from "../ui/kit"
import { web } from "../ui/todoFx"
import { useTd } from "../ui/tokens"
import { projectCards, type ProjectCard } from "./viewsModel"

interface Props {
  appId: string
  onOpenProject: (projectId: string) => void
  onError: (message: string) => void
}

/** @spec TASKW-REQ-6 */
export function ProjectsView({ appId, onOpenProject, onError }: Props) {
  const td = useTd()
  const { t } = useTranslation()
  useEffect(() => subscribeProjects(appId), [appId])
  const projects = useAppSlice(appId, (s) => s.projects)
  const cards = useMemo(() => projectCards(projects), [projects])
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState("")
  const [creating, setCreating] = useState(false)

  const create = async () => {
    const text = name.trim()
    if (!text || creating) return
    setCreating(true)
    try {
      await createProject(appId, text)
      setName("")
      setAdding(false)
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err))
    } finally {
      setCreating(false)
    }
  }

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingTop: 12, gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {adding ? (
          <>
            <Field
              autoFocus
              testID="projects-new-name"
              value={name}
              onChangeText={setName}
              onSubmitEditing={() => void create()}
              placeholder={t("tasks.projects.namePlaceholder")}
              accessibilityLabel={t("tasks.projects.namePlaceholder")}
              style={{ flex: 1, minWidth: 180, maxWidth: 360 }}
            />
            <Btn sm tone="pri" disabled={!name.trim() || creating} onPress={() => void create()}>
              {t("tasks.projects.create")}
            </Btn>
            <Btn sm tone="ghost" onPress={() => setAdding(false)}>
              {t("todo.cancel")}
            </Btn>
          </>
        ) : (
          <Btn sm tone="out" icon="plus" onPress={() => setAdding(true)}>
            {t("tasks.projects.new")}
          </Btn>
        )}
      </View>

      <View testID="projects-active" style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {cards.active.length === 0 ? (
          <Tx s={13} lh={18} c={td.text3} style={{ paddingVertical: 6 }}>
            {t("tasks.projects.none")}
          </Tx>
        ) : (
          cards.active.map((c) => <Card key={c.project.nodeId} card={c} onPress={onOpenProject} />)
        )}
      </View>

      {cards.archived.length > 0 ? (
        <View testID="projects-archived">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: archivedOpen }}
            testID="projects-archived-toggle"
            onPress={() => setArchivedOpen((v) => !v)}
            style={[{ flexDirection: "row", alignItems: "center", gap: 6, height: 30, alignSelf: "flex-start" }, web({ cursor: "pointer" }) as ViewStyle]}
          >
            <View style={web({ transform: archivedOpen ? "none" : "rotate(-90deg)", transition: "transform .2s cubic-bezier(.16,1,.3,1)" }) as ViewStyle}>
              <Ph name="caret-down" size={10} color={td.text3} />
            </View>
            <Tx s={10.5} lh={14} c={td.txs} ls={1.5} upper>
              {t("tasks.projects.archived", { count: cards.archived.length })}
            </Tx>
          </Pressable>
          {archivedOpen ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 6 }}>
              {cards.archived.map((c) => (
                <Card key={c.project.nodeId} card={c} onPress={onOpenProject} />
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
  )
}

/** A project card (`.pcard`): serif name, description, the state bar, % done and blocked. @spec TASKW-REQ-6 */
function Card({ card, onPress }: { card: ProjectCard; onPress: (id: string) => void }) {
  const td = useTd()
  const { t } = useTranslation()
  const p = card.project
  return (
    <Pressable
      testID={`project-card-${p.nodeId}`}
      accessibilityRole="button"
      accessibilityLabel={p.name}
      onPress={() => onPress(p.nodeId)}
      style={({ hovered }: any) => [
        {
          flexGrow: 1,
          flexBasis: 240,
          maxWidth: 420,
          minWidth: 0,
          padding: 14,
          borderRadius: 14,
          backgroundColor: td.card,
          borderWidth: 1,
          borderColor: hovered ? td.borderStrong : "transparent",
          opacity: p.archived ? 0.7 : 1,
        },
        web({ cursor: "pointer", boxShadow: td.sheetShadow, transition: "border-color .12s" }) as ViewStyle,
      ]}
    >
      <Tx f="serif" s={22} lh={26} c={td.text} lines={2}>
        {p.name}
      </Tx>
      {p.description ? (
        <Tx s={13} lh={18} c={td.text3} lines={2} style={{ marginTop: 4 }}>
          {p.description}
        </Tx>
      ) : null}
      <View
        testID={`project-card-bar-${p.nodeId}`}
        style={{ flexDirection: "row", height: 8, borderRadius: 8, overflow: "hidden", backgroundColor: td.wash2, marginTop: 12 }}
      >
        {card.segments.map((s) => (
          <View key={s.state} style={{ width: `${s.share * 100}%`, height: "100%", backgroundColor: td.st[s.state] }} />
        ))}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
        <Chip>{t("tasks.projects.done", { percent: card.percentDone })}</Chip>
        {card.blocked > 0 ? <Chip>{t("tasks.projects.blocked", { count: card.blocked })}</Chip> : null}
      </View>
    </Pressable>
  )
}

function Chip({ children }: { children: string }) {
  const td = useTd()
  return (
    <View style={{ height: 20, paddingHorizontal: 8, borderRadius: 100, backgroundColor: td.wash2, justifyContent: "center" }}>
      <Tx s={12} lh={14} c={td.text2}>
        {children}
      </Tx>
    </View>
  )
}
