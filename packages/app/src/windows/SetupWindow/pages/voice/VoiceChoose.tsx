import { View } from "react-native"
import { useTranslation } from "react-i18next"
import { Badge, Btn, Card, Note, Ph, T, Tile } from "../../../../components/ui/ds"
import { useColors } from "../../../../components/mca/primitives/useColors"
import { formatSize } from "@teros/shared"

interface Pro {
  tone: "good" | "warn"
  text: string
}

function Option({
  icon,
  badge,
  title,
  desc,
  points,
  action,
  onPress,
  testID,
  disabledReason,
}: {
  icon: string
  badge: string
  title: string
  desc: string
  points: Pro[]
  action: string
  onPress: () => void
  testID: string
  disabledReason?: string
}) {
  const c = useColors()
  return (
    <Card xl pad={24} style={{ flexGrow: 1, flexBasis: 300, flexShrink: 1, gap: 12, alignSelf: "stretch" }} testID={testID}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <Tile icon={icon} sm />
        <Badge>{badge}</Badge>
      </View>
      <T step="2xl">{title}</T>
      <T step="sm" tone="text2" style={{ minHeight: 40 }}>
        {desc}
      </T>
      <View style={{ gap: 8, flex: 1 }}>
        {points.map((p) => (
          <View key={p.text} style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
            <Ph name={p.tone === "good" ? "check" : "warning"} size={16} color={p.tone === "good" ? c.tint.g.tx : c.tint.a.tx} />
            <T step="sm" tone="text2" style={{ flex: 1 }}>
              {p.text}
            </T>
          </View>
        ))}
      </View>
      <View style={{ alignSelf: "flex-start", marginTop: 8 }}>
        <Btn variant="primary" size="md" disabledReason={disabledReason} onPress={onPress} testID={`${testID}-pick`}>
          {action}
        </Btn>
      </View>
    </Card>
  )
}

export function VoiceChoose({
  diskBytes,
  localReason,
  onLocal,
  onOnline,
}: {
  diskBytes?: number
  localReason?: string
  onLocal: () => void
  onOnline: () => void
}) {
  const { t } = useTranslation()
  return (
    <View style={{ gap: 24 }}>
      <Note tone="info" icon="info">
        {`${t("setup.voice.choose.howTitle")}\n${t("setup.voice.choose.howBody")}`}
      </Note>
      <T step="xl">{t("setup.voice.choose.where")}</T>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 24 }}>
        <Option
          testID="voice-option-local"
          icon="desktop"
          badge={t("setup.voice.choose.local.badge")}
          title={t("setup.voice.choose.local.title")}
          desc={t("setup.voice.choose.local.desc")}
          points={[
            { tone: "good", text: t("setup.voice.choose.local.private") },
            { tone: "good", text: t("setup.voice.choose.local.free") },
            { tone: "warn", text: t("setup.voice.choose.local.disk", { size: formatSize(diskBytes ?? 2_700_000_000) }) },
            { tone: "warn", text: t("setup.voice.choose.local.slow") },
          ]}
          action={t("setup.voice.choose.pick")}
          disabledReason={localReason}
          onPress={onLocal}
        />
        <Option
          testID="voice-option-online"
          icon="cloud"
          badge={t("setup.voice.choose.online.badge")}
          title={t("setup.voice.choose.online.title")}
          desc={t("setup.voice.choose.online.desc")}
          points={[
            { tone: "good", text: t("setup.voice.choose.online.noInstall") },
            { tone: "good", text: t("setup.voice.choose.online.yours") },
            { tone: "warn", text: t("setup.voice.choose.online.sent") },
            { tone: "warn", text: t("setup.voice.choose.online.paid") },
          ]}
          action={t("setup.voice.choose.pick")}
          onPress={onOnline}
        />
      </View>
      <Card nested pad={20} style={{ gap: 4 }}>
        <T step="lg">{t("setup.voice.help.title")}</T>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", paddingVertical: 8 }}>
          <T step="sm">{t("setup.voice.help.local")} </T>
          <Btn size="sm" variant="ghost" disabledReason={localReason} onPress={onLocal}>
            {`→ ${t("setup.voice.choose.local.title")}`}
          </Btn>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", paddingVertical: 8 }}>
          <T step="sm">{t("setup.voice.help.online")} </T>
          <Btn size="sm" variant="ghost" onPress={onOnline}>
            {`→ ${t("setup.voice.choose.online.title")}`}
          </Btn>
        </View>
        <T step="sm" tone="text2" style={{ paddingVertical: 8 }}>
          {t("setup.voice.help.later")}
        </T>
      </Card>
    </View>
  )
}
