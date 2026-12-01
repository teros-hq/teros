import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { Avatar } from "../../../components/Avatar"
import { useColors } from "../../../components/mca/primitives/useColors"
import { ChipBtn, Ph, T } from "../../../components/ui/ds"
import { useToast } from "../../../components/Toast"
import { isAdminRole } from "../../../services/windowRegistry"
import { useAuthStore } from "../../../store/authStore"
import {
  type IriaAgent,
  type IriaQuestion,
  type IriaQuestionKind,
  type IriaTopic,
  openIriaChat,
  resolveIria,
} from "./openIriaChat"

export type AskIriaProps = {
  topic: IriaTopic
  questions: IriaQuestion[]
}

export const KIND_ICON: Record<IriaQuestionKind, string> = {
  explain: "chat-circle",
  act: "lightning",
  guide: "sparkle",
}

export function AskIria({ topic, questions }: AskIriaProps) {
  const { t } = useTranslation()
  const c = useColors()
  const toast = useToast()
  const isAdmin = useAuthStore((s) => isAdminRole(s.user?.role))
  const [iria, setIria] = useState<IriaAgent | null>(null)
  const [busy, setBusy] = useState<number | null>(null)

  useEffect(() => {
    if (!isAdmin) return
    let alive = true
    resolveIria().then((agent) => {
      if (alive) setIria(agent)
    })
    return () => {
      alive = false
    }
  }, [isAdmin])

  if (!isAdmin || questions.length === 0) return null

  const ask = async (index: number) => {
    if (busy !== null) return
    setBusy(index)
    try {
      const channelId = await openIriaChat(questions[index].text, topic)
      if (!channelId) toast.error(t("setup.iria.noAgent"))
    } catch {
      toast.error(t("setup.iria.openFailed"))
    } finally {
      setBusy(null)
    }
  }

  const name = iria?.name ?? "Iria"

  return (
    <View style={{ gap: 8 }} testID={`ask-iria-${topic}`}>
      <T step="12" tone="text3">
        {t("setup.iria.ask", { name })}
      </T>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {questions.map((q, i) => (
          <ChipBtn
            key={`${q.kind}-${q.text}`}
            lg
            disabled={busy !== null}
            onPress={() => void ask(i)}
            accessibilityLabel={`${q.text}. ${t(`setup.iria.kind.${q.kind}`, { name })}`}
            testID={`ask-iria-${topic}-${i}`}
            style={{ paddingLeft: 4, maxWidth: "100%" }}
          >
            <Avatar name={name} imageUrl={iria?.avatarUrl} size={26} isAgent status={busy === i ? "busy" : undefined} />
            <T step="sm" tone="text" numberOfLines={2} style={{ flexShrink: 1 }}>
              {q.text}
            </T>
            <Ph name={KIND_ICON[q.kind]} size={14} color={c.accent} />
          </ChipBtn>
        ))}
      </View>
    </View>
  )
}
