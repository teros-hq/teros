import type { AppNotConfiguredResult, Requirement } from "@teros/shared"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { isAdminRole } from "../../services/windowRegistry"
import { useAuthStore } from "../../store/authStore"
import { useTilingStore } from "../../store/tilingStore"
import { Btn, Card, Ph, T } from "../ui/ds"
import { useColors } from "../mca/primitives/useColors"
import { RequirementList } from "./RequirementList"

export function AppSetupCard({ gap }: { gap: AppNotConfiguredResult }) {
  const { t } = useTranslation()
  const c = useColors()
  const isAdmin = useAuthStore((s) => isAdminRole(s.user?.role))
  const openWindow = useTilingStore((s) => s.openWindow)
  const items: Requirement[] = gap.missing.map((m) => ({
    id: m.id,
    kind: "app",
    title: m.title,
    level: "optional",
    who: m.who,
    state: "missing",
    source: "none",
  }))
  const first = gap.missing.find((m) => m.who === "operator") ?? gap.missing[0]
  return (
    <Card nested pad={12} style={{ gap: 10, marginVertical: 4 }}>
      <View testID="app-setup-card" style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Ph name="wrench" size={15} color={c.tint.a.tx} />
          <T step="sm">{t("setup.gate.chatCardTitle", { app: gap.app })}</T>
        </View>
        <RequirementList items={items} compact />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {isAdmin && first ? (
            <Btn
              size="sm"
              variant="sec"
              icon="wrench"
              testID="app-setup-card-open"
              onPress={() => openWindow("mcas", gap.mcaId ? { focus: gap.mcaId } : {}, false)}
            >
              {t("setup.actions.openAgentApps")}
            </Btn>
          ) : (
            <T step="12" tone="text2">
              {t("setup.gate.askAdmin")}
            </T>
          )}
          <T step="12" tone="text3">
            {t("setup.gate.nothingSent")}
          </T>
        </View>
      </View>
    </Card>
  )
}
