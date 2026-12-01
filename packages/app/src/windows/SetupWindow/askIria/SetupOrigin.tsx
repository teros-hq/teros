import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { useColors } from "../../../components/mca/primitives/useColors"
import { Btn, T } from "../../../components/ui/ds"
import { useChatStore } from "../../../store/chatStore"
import { useTilingStore } from "../../../store/tilingStore"
import { isSetupTopic } from "./openIriaChat"

export function SetupOrigin({ channelId }: { channelId?: string | null }) {
  const { t } = useTranslation()
  const c = useColors()
  const topic = useChatStore((s) => (channelId ? s.channels[channelId]?.setupTopic : undefined))
  const openWindow = useTilingStore((s) => s.openWindow)
  if (!channelId || !isSetupTopic(topic)) return null
  const where = topic === "general" ? t("setup.iria.from") : `${t("setup.iria.from")} › ${t(`setup.iria.topic.${topic}`)}`
  return (
    <View
      testID="setup-origin"
      style={{
        flexDirection: "row",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 8,
        paddingHorizontal: 16,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderBottomColor: c.border,
      }}
    >
      <T step="12" tone="text3" style={{ flex: 1, minWidth: 160 }}>
        {t("setup.iria.origin", { where })}
      </T>
      <Btn
        size="sm"
        variant="sec"
        icon="arrow-left"
        testID="setup-origin-back"
        onPress={() => openWindow("setup", topic === "general" ? {} : { page: topic }, false)}
      >
        {t("setup.iria.back")}
      </Btn>
    </View>
  )
}
