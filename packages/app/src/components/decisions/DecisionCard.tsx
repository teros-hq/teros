/**
 * One decision, the same card wherever it is asked (DECI-REQ-8, DECI-REQ-12).
 * From top to bottom: the company and who asks, a link to where it comes from,
 * the question, one paragraph, what has to be seen, the controls and "Something
 * else". The look is the approved mock-up; nothing is added to it here.
 */
import type { DecisionCard as Decision, DecisionTalk, DecisionValue } from "@teros/shared"
import { type ReactNode, useState } from "react"
import { useTranslation } from "react-i18next"
import { Linking, Pressable, View } from "react-native"
import type { DecisionRef, DecisionWords } from "../../services/DecisionApi"
import { getTerosClient } from "../../services/terosClientSingleton"
import { useAuthStore } from "../../store/authStore"
import { useTilingStore } from "../../store/tilingStore"
import { formatDuration } from "../chat/bubbles/VoiceBubble"
import { useColors } from "../mca/primitives/useColors"
import { Btn, Card, Ph, T } from "../ui/ds"
import { AskHead, AskSheet } from "../waiting/AskCard"
import { TellAgent, wordsOf } from "../waiting/TellAgent"
import { shortName } from "../waiting/waitingText"
import { DecisionControls } from "./DecisionControls"
import { DecisionImage } from "./DecisionImage"
import { DecisionAnswer, DecisionFoot } from "./DecisionOutcome"
import { openOrigin } from "./openOrigin"
import { useDecision } from "./useDecision"

/** Where the card is drawn: its own origin needs no link there. */
type Place = "conversation" | "task" | "window"

function Head({ d, place }: { d: Decision; place: Place }) {
  const { proposer, origin } = d
  return (
    <AskHead
      company={d.workspaceName}
      askers={[
        {
          name: proposer.name,
          role: proposer.role,
          avatarUrl: proposer.avatarUrl,
          isAgent: proposer.kind === "agent",
        },
      ]}
      origin={
        origin && origin.kind !== place
          ? { kind: origin.kind, open: () => void openOrigin(d.workspaceId, origin) }
          : null
      }
    />
  )
}

function Said({ talk }: { talk: DecisionTalk }) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user?.userId)
  const c = useColors()
  return (
    <View testID="decision-talk" style={{ gap: 2 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <T step="sm" tone="text2">
          {talk.from === "person" && talk.id === me ? t("decisions.you") : shortName(talk.name)}
        </T>
        {talk.audio ? (
          <View
            accessibilityLabel={t("decisions.voiceNote", {
              time: formatDuration(talk.audio.seconds),
            })}
            style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
          >
            <Ph name="microphone" size={13} weight="fill" color={c.text2} />
            <T step="code" tone="text2">
              {formatDuration(talk.audio.seconds)}
            </T>
          </View>
        ) : null}
        {talk.files.map((file) => (
          <View key={file.url} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Ph name="file-text" size={13} color={c.text2} />
            <T step="code" tone="text2">
              {file.name}
            </T>
          </View>
        ))}
      </View>
      {talk.text ? <T step="base">{talk.text}</T> : null}
    </View>
  )
}

function Documents({ d }: { d: Decision }) {
  const { t } = useTranslation()
  const c = useColors()
  const [hover, setHover] = useState<string | null>(null)
  const open = (target: string) => {
    if (target.startsWith("https://")) void Linking.openURL(target)
    else
      useTilingStore
        .getState()
        .openWindow("file-viewer", { filePath: target, workspaceId: d.workspaceId }, false)
  }
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {d.documents.map((doc) => (
        <Pressable
          key={doc.target}
          testID="decision-document"
          accessibilityRole="button"
          accessibilityLabel={t("decisions.openDocument", { name: doc.title })}
          onPress={() => open(doc.target)}
          onHoverIn={() => setHover(doc.target)}
          onHoverOut={() => setHover(null)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            minHeight: 40,
            maxWidth: "100%",
            paddingHorizontal: 14,
            paddingVertical: 8,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: c.border,
            backgroundColor: hover === doc.target ? c.wash : "transparent",
          }}
        >
          <Ph name="file-text" size={18} color={c.text} />
          <T step="base" style={{ flexShrink: 1 }}>
            {doc.title}
          </T>
          <Ph name="arrow-up-right" size={14} color={c.text3} />
        </Pressable>
      ))}
    </View>
  )
}

/** What will be seen or sent if the answer is yes. A card shows at most one. */
function Piece({ d }: { d: Decision }) {
  const c = useColors()
  if (!d.piece) return null
  if (d.piece.kind === "image") {
    return (
      <DecisionImage
        image={d.piece.image}
        workspaceId={d.workspaceId}
        label={d.question}
        style={{ width: "100%", height: 260 }}
      />
    )
  }
  return (
    <View
      testID="decision-piece"
      style={{
        backgroundColor: c.nest,
        borderRadius: 8,
        paddingHorizontal: 16,
        paddingVertical: 14,
      }}
    >
      <T step="base" selectable>
        {d.piece.text}
      </T>
    </View>
  )
}

/** The chat's Composer in place of the controls: text, voice note and files. @spec DECI-REQ-13 */
function SomethingElse({
  d,
  onSay,
  onBack,
}: {
  d: Decision
  onSay: (words: DecisionWords) => Promise<boolean>
  onBack: () => void
}) {
  const { t } = useTranslation()
  return (
    <TellAgent
      draftKey={`decision:${d.decisionId}`}
      placeholder={t("decisions.tell", { name: shortName(d.proposer.name) })}
      onBack={onBack}
      onSend={async (...said) => ({ success: await onSay(await wordsOf(said)) })}
    />
  )
}

function Line({ children }: { children: ReactNode }) {
  return (
    <View style={{ minHeight: 40, justifyContent: "center" }}>
      <T step="base" tone="text2">
        {children}
      </T>
    </View>
  )
}

/** The bottom of the card: one thing at a time. */
function Act({
  d,
  full,
  onChange,
  onShowNew,
}: {
  d: Decision
  /** With everything the question had. */
  full: boolean
  onChange: (d: Decision) => void
  onShowNew: () => void
}) {
  const { t } = useTranslation()
  const [writing, setWriting] = useState(false)
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  const ref = { workspaceId: d.workspaceId, decisionId: d.decisionId }

  const send = async (request: Promise<{ decision: Decision }>) => {
    setSending(true)
    setFailed(false)
    try {
      onChange((await request).decision)
      return true
    } catch (e) {
      console.error("[decisions] could not save", d.decisionId, e)
      setFailed(true)
      return false
    } finally {
      setSending(false)
    }
  }
  const { decision: api } = getTerosClient()
  const body = () => {
    if (d.answer) {
      return (
        <>
          <View style={{ opacity: d.status === "replaced" ? 0.45 : 1 }}>
            <DecisionAnswer d={d} full={full} />
          </View>
          <DecisionFoot
            d={d}
            answer={d.answer}
            full={full}
            onUndo={() => !sending && void send(api.undo(ref))}
            onShowNew={onShowNew}
          />
        </>
      )
    }
    if (d.agentReading) {
      const last = d.talk.filter((x) => x.from === "person").at(-1)
      return (
        <Line>
          {t(last?.audio ? "decisions.listening" : "decisions.reading", {
            name: shortName(d.proposer.name),
          })}
        </Line>
      )
    }
    if (!d.canAnswer || !d.ask) return <Line>{t("decisions.waits")}</Line>
    if (writing) {
      return (
        <SomethingElse
          d={d}
          onBack={() => setWriting(false)}
          onSay={async (words) => {
            const sent = await send(api.say(ref, words))
            if (sent) setWriting(false)
            return sent
          }}
        />
      )
    }
    return (
      <DecisionControls
        // Asked again with other words, the controls start again from what is recommended.
        key={JSON.stringify(d.ask)}
        ask={d.ask}
        question={d.question}
        workspaceId={d.workspaceId}
        onAnswer={(value: DecisionValue) => !sending && void send(api.answer(ref, value))}
        other={
          <Btn variant="ghost" testID="decision-something-else" onPress={() => setWriting(true)}>
            {t("decisions.somethingElse")}
          </Btn>
        }
      />
    )
  }
  return (
    <View accessibilityLiveRegion="polite" style={{ gap: 14, opacity: sending ? 0.6 : 1 }}>
      {body()}
      {failed ? (
        <T step="sm" tone="danger" accessibilityRole="alert">
          {t("decisions.failed")}
        </T>
      ) : null}
    </View>
  )
}

/** @spec DECI-REQ-8, DECI-REQ-12 */
export function DecisionCard({ workspaceId, decisionId, place }: DecisionRef & { place: Place }) {
  const { t } = useTranslation()
  const { decision: d, setDecision, failed, reload } = useDecision({ workspaceId, decisionId })
  const [more, setMore] = useState(false)
  const [showNew, setShowNew] = useState(false)
  if (!d) {
    return (
      <Card pad={20} style={{ minHeight: 120, width: "100%", maxWidth: 600 }}>
        {failed ? (
          <View style={{ gap: 8, alignItems: "flex-start" }}>
            <T step="base" tone="text2">
              {t("decisions.loadFailed")}
            </T>
            <Btn variant="sec" onPress={() => void reload()}>
              {t("decisions.retry")}
            </Btn>
          </View>
        ) : null}
      </Card>
    )
  }
  const full = !d.answer || more
  const card = (
    <AskSheet testID="decision-card">
      <Head d={d} place={place} />
      <T step="xl" accessibilityRole="header">
        {d.question}
      </T>
      {d.answer ? (
        <Btn
          testID="decision-more"
          variant="ghost"
          size="sm"
          onPress={() => setMore(!more)}
          style={{ alignSelf: "flex-start", marginLeft: -12, marginVertical: -10 }}
        >
          {t(more ? "decisions.lessInfo" : "decisions.moreInfo")}
        </Btn>
      ) : null}
      {full ? (
        <T step="base" tone="text2">
          {d.context}
        </T>
      ) : null}
      {d.talk.map((talk) => (
        <Said key={talk.at} talk={talk} />
      ))}
      {full ? <Piece d={d} /> : null}
      {full && d.documents.length ? <Documents d={d} /> : null}
      <Act d={d} full={full} onChange={setDecision} onShowNew={() => setShowNew(!showNew)} />
    </AskSheet>
  )
  if (!showNew || !d.replacedBy) return card
  return (
    <View style={{ gap: 12 }}>
      {card}
      <DecisionCard workspaceId={workspaceId} decisionId={d.replacedBy} place={place} />
    </View>
  )
}
