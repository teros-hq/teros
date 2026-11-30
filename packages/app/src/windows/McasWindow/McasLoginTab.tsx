import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { RequirementList } from "../../components/setup/RequirementList"
import { isSignInRequirement } from "../../components/setup/appRequirements"
import { FullscreenLoader } from "../../components/ui"
import { Note, Page, T } from "../../components/ui/ds"
import { useSetupStore } from "../../store/setupStore"
import { SetupRowBody } from "../SetupWindow/SetupRowBody"

export function McasLoginTab() {
  const { t } = useTranslation()
  const status = useSetupStore((s) => s.status)
  const refresh = useSetupStore((s) => s.refresh)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    refresh().then((s) => setFailed(!s))
  }, [refresh])

  const items = useMemo(() => (status?.requirements ?? []).filter(isSignInRequirement), [status])

  if (!status && !failed) return <FullscreenLoader variant="default" label={t("common.loading")} />

  return (
    <Page padTop={0}>
      <View style={{ gap: 12 }} testID="mcas-login">
        <T step="sm" tone="text2">
          {t("mca.login.lead")}
        </T>
        {!status ? (
          <Note tone="red" icon="warning-circle">
            {t("setup.loadFailed", { message: "unreachable" })}
          </Note>
        ) : (
          <RequirementList
            items={items}
            expandedId={expanded}
            onToggle={(id) => setExpanded((cur) => (cur === id ? null : id))}
            renderBody={(r) => <SetupRowBody item={r} onSaved={() => void refresh()} />}
          />
        )}
      </View>
    </Page>
  )
}
