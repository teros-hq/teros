/**
 * Home of Focus mode: the main agent says hello and there is one box to ask.
 *
 * @spec FOCUS-REQ-10
 */
import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native"
import { getTerosClient } from "../../services/terosClientSingleton"
import { audioToBase64, useChatInput } from "../../hooks/chat/useChatInput"
import { useRecentConversations } from "../../hooks/navbar/useRecentConversations"
import { useAuthStore } from "../../store/authStore"
import { useNavbarStore } from "../../store/navbarStore"
import { useTilingStore } from "../../store/tilingStore"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { subscribeApp, useAppSlice } from "../../windows/TodoWindow/data/todoStore"
import { useTodoApp } from "../../windows/TodoWindow/data/useTodoApp"
import { openTasks } from "../../windows/TodoWindow/scope/openTasks"
import { Avatar } from "../Avatar"
import { ChatPaneContext } from "../chat/bubbles/shared"
import { type AudioRecording, InputComposer } from "../InputComposer"
import { colors as semantic } from "../mca/primitives/colors"
import { useColors } from "../mca/primitives/useColors"
import { MOBILE_BREAKPOINT, relTime } from "../navbar/primitives"
import { useToast } from "../Toast"
import { Btn, Ph, T } from "../ui/ds"
import { useAskRequest } from "./askRequest"
import { openWaiting } from "../waiting/openWaiting"
import { useWaiting } from "../waiting/useWaiting"
import { WaitingItemRow } from "../waiting/WaitingItemRow"

const EXAMPLES = [
  { key: "write", icon: "envelope-simple" },
  { key: "plan", icon: "calendar-blank" },
  { key: "learn", icon: "magnifying-glass" },
] as const

const SHOWN = 3
const noop = () => {}

async function transcribe(audio: AudioRecording): Promise<string> {
  const { base64Data, mimeType } = await audioToBase64(audio)
  return (await getTerosClient().channel.transcribeAudio(base64Data, mimeType)).text
}

/** The last finished tasks of the workspace, newest first. */
function useLastDone() {
  const app = useTodoApp({})
  const appId = app.status === "ready" ? app.appId : null
  useEffect(() => (appId ? subscribeApp(appId) : undefined), [appId])
  const nodes = useAppSlice(appId, (s) => s.nodes)
  return useMemo(
    () =>
      nodes
        .filter((n) => n.state === "done" && n.completedAt)
        .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))
        .slice(0, SHOWN),
    [nodes],
  )
}

/** Whether the account has no conversation in this workspace; null until it is known. */
function useIsNew(workspaceId: string | null): boolean | null {
  const { recentConversations, refreshConversations } = useRecentConversations()
  const [knownFor, setKnownFor] = useState<string | null>(null)
  useEffect(() => {
    if (!workspaceId) return
    let live = true
    refreshConversations().then(
      () => live && setKnownFor(workspaceId),
      (err) => console.error("[Focus] conversations failed to load:", err),
    )
    return () => {
      live = false
    }
  }, [workspaceId, refreshConversations])
  return workspaceId && knownFor === workspaceId ? recentConversations.length === 0 : null
}

/** @spec FOCUS-REQ-10 */
export function FocusHome() {
  const { t } = useTranslation()
  const c = useColors()
  const toast = useToast()
  const phone = useWindowDimensions().width < MOBILE_BREAKPOINT
  const name = useAuthStore((s) => s.user?.name)?.trim().split(/\s+/)[0]
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  // The person's main agent (the navbar's chip), or the workspace's first.
  const agents = useNavbarStore((s) => s.agents)
  const agent = agents.find((a) => !a.workspaceId) ?? agents.find((a) => a.workspaceId === workspaceId)
  const { rows: waiting } = useWaiting(workspaceId)
  const isNew = useIsNew(workspaceId)
  const done = useLastDone()
  const composer = useRef<View>(null)
  const asked = useAskRequest((s) => s.n)
  const [sending, setSending] = useState(false)

  const open = (type: string, props: Record<string, unknown> = {}) =>
    useTilingStore.getState().openWindow(type, { workspaceId: workspaceId ?? undefined, ...props })

  // "Ask for something": the cursor goes to the box (the composer focuses itself when it mounts).
  const askedBefore = useRef(asked)
  useEffect(() => {
    if (asked === askedBefore.current || Platform.OS !== "web") return
    askedBefore.current = asked
    const root = composer.current as unknown as HTMLElement | null
    root?.querySelector<HTMLElement>('[data-compose="field"] textarea, [data-compose="field"] input')?.focus()
  }, [asked])

  // A new conversation, as in the chat: text, a voice note or files.
  const { handleSend } = useChatInput({
    channelId: undefined,
    initialAgentId: agent?.agentId,
    workspaceId: workspaceId ?? undefined,
    conversation: null,
    onChannelCreated: (channelId) => open("chat", { channelId, agentId: agent?.agentId, agentName: agent?.name }),
    onTitleChange: undefined,
    setModelString: noop,
    setModelName: noop,
    setProviderName: noop,
    setConversation: noop,
    onArchived: undefined,
  })
  const send: typeof handleSend = async (text, audio, ...rest) => {
    const result = await handleSend(text, audio, ...rest)
    // The composer keeps what was written and says it itself for a voice note.
    if (!result.success && !audio) toast.error(t("focus.sendFailed"))
    return result
  }
  const sendExample = async (text: string) => {
    if (sending) return
    setSending(true)
    await send(text)
    setSending(false)
  }

  const agentName = agent?.name.split(" ")[0]
  const hello = isNew && agentName ? "focus.helloNew" : "focus.hello"
  const sub = isNew ? "focus.subNew" : waiting.length ? "focus.subWaiting" : "focus.sub"

  return (
    <ScrollView testID="focus-home" contentContainerStyle={{ flexGrow: 1, justifyContent: "center", alignItems: "center", padding: phone ? 16 : 24 }}>
      <View style={{ width: "100%", maxWidth: 680, gap: 24, paddingVertical: 24 }}>
        <View style={{ alignItems: "center", gap: 12 }}>
          {agent ? <Avatar name={agent.name} imageUrl={agent.avatarUrl} size={64} isAgent /> : null}
          <T step={phone ? "3xl" : "4xl"} center accessibilityRole="header">
            {t(hello, { name: name ? `, ${name}` : "", agent: agentName })}
          </T>
          {isNew !== null ? (
            <T step="base" tone="text2" center>
              {t(sub)}
            </T>
          ) : null}
        </View>

        {/* The chat's composer: files, voice notes, dictation and mentions. Its side
            padding is taken back so the pill is as wide as the rest of Home. */}
        <View ref={composer} testID="focus-composer" style={{ marginHorizontal: phone ? -10 : -28, marginVertical: -8 }}>
          <ChatPaneContext.Provider value={{ width: 0, compact: phone, narrow: phone }}>
            <InputComposer onSend={send} onTranscribe={transcribe} disabled={!agent || sending} placeholder={t("focus.askBox")} workspaceId={workspaceId ?? undefined} />
          </ChatPaneContext.Provider>
        </View>

        {isNew ? (
          <View style={{ gap: 8 }}>
            <T step="sm" tone="text2" style={{ paddingHorizontal: 4 }}>
              {t("focus.examples.title")}
            </T>
            {EXAMPLES.map((e) => (
              <Pressable
                key={e.key}
                testID={`focus-example-${e.key}`}
                accessibilityRole="button"
                disabled={sending || !agent}
                onPress={() => void sendExample(t(`focus.examples.${e.key}`))}
                style={({ hovered }: any) => ({
                  minHeight: 64,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 16,
                  paddingHorizontal: 20,
                  paddingVertical: 8,
                  borderRadius: 16,
                  backgroundColor: hovered ? c.wash2 : c.bgItem,
                })}
              >
                <Ph name={e.icon} size={22} color={c.accent} />
                <View style={{ flex: 1 }}>
                  <T step="base">{t(`focus.examples.${e.key}`)}</T>
                  <T step="sm" tone="text2">
                    {t(`focus.examples.${e.key}Hint`)}
                  </T>
                </View>
              </Pressable>
            ))}
          </View>
        ) : null}

        {waiting.length ? (
          <View style={{ gap: 8 }}>
            <T step="xl" style={{ paddingHorizontal: 4 }} accessibilityRole="header">
              {t("waiting.title")}
            </T>
            {waiting.slice(0, SHOWN).map((row) => (
              <WaitingItemRow key={row.id} row={row} />
            ))}
            {waiting.length > SHOWN ? (
              <Btn variant="ghost" iconRight="arrow-right" onPress={() => openWaiting()} style={{ alignSelf: "flex-start" }}>
                {t("focus.waitingAll", { count: waiting.length })}
              </Btn>
            ) : null}
          </View>
        ) : null}

        {done.length ? (
          <View style={{ gap: 4 }}>
            <T step="xl" style={{ paddingHorizontal: 4 }} accessibilityRole="header">
              {t("focus.lastDone")}
            </T>
            {done.map((n) => (
              <Pressable
                key={n.nodeId}
                accessibilityRole="button"
                onPress={() => openTasks(workspaceId, { scopeId: n.project?.nodeId ?? null })}
                style={({ hovered }: any) => ({
                  minHeight: 48,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  paddingHorizontal: 8,
                  borderRadius: 8,
                  backgroundColor: hovered ? c.wash : "transparent",
                })}
              >
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: semantic.green }} />
                <T step="base" ellipsis style={{ flex: 1 }}>
                  {n.text}
                </T>
                <T step="code" tone="text2">
                  {relTime(new Date(n.completedAt ?? 0).toISOString())}
                </T>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    </ScrollView>
  )
}
