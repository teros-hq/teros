import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { requirementReason } from "../../../components/setup/requirementText"
import { Btn, Card, Note, Page, PageHead, T } from "../../../components/ui/ds"
import { useSetupStore } from "../../../store/setupStore"
import { SetupRowBody } from "../SetupRowBody"
import { StatusPill, statusWordOf } from "../ui"
import type { SetupPageProps } from "./types"

export default function RuntimePage({ onBack }: SetupPageProps) {
  const { t } = useTranslation()
  const status = useSetupStore((s) => s.status)
  const refresh = useSetupStore((s) => s.refresh)
  const runtime = status?.requirements.find((r) => r.id === "apps.runtime")
  const word = statusWordOf(runtime, "working")
  const fine = runtime?.state === "ready"
  const reason = runtime && !fine ? requirementReason(t, runtime) : null
  const hasRun = !!runtime && !fine && runtime.fix?.kind === "run"

  return (
    <Page narrow>
      <Btn size="sm" variant="ghost" icon="arrow-left" testID="setup-page-back" onPress={onBack} style={{ alignSelf: "flex-start", marginBottom: 12 }}>
        {t("setup.runtimePage.back")}
      </Btn>
      <PageHead title={t("setup.runtimePage.title")} lead={t("setup.runtimePage.lead")} />
      <View style={{ gap: 16 }} testID="setup-runtime-page">
        {!runtime ? (
          <Note tone="neutral" icon="info">
            {t("setup.runtimePage.unknown")}
          </Note>
        ) : (
          <Card pad={20} style={{ gap: 12 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <T step="base">{fine ? t("setup.runtimePage.title") : t("setup.runtimePage.brokenTitle")}</T>
              <StatusPill status={word} testID="setup-runtime-status" />
            </View>
            {fine ? (
              <T step="sm" tone="text2" testID="setup-runtime-fine">
                {t("setup.runtimePage.fine")}
              </T>
            ) : null}
            {reason ? (
              <T step="sm" tone="text2" testID="setup-runtime-reason">
                {reason}
              </T>
            ) : null}
            {hasRun ? (
              <View style={{ gap: 8 }}>
                <T step="base">{t("setup.runtimePage.todo")}</T>
                <SetupRowBody item={runtime} onSaved={() => void refresh()} />
              </View>
            ) : null}
          </Card>
        )}
      </View>
    </Page>
  )
}
