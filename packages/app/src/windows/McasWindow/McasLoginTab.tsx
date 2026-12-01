import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { requirementReason, requirementTitle } from "../../components/setup/requirementText"
import { isSignInRequirement } from "../../components/setup/appRequirements"
import { FullscreenLoader } from "../../components/ui"
import { LGroup, Note, Page, T } from "../../components/ui/ds"
import { useSetupStore } from "../../store/setupStore"
import { SetupRow, statusWordOf } from "../SetupWindow/ui"
import { McasSignInPage } from "./McasSignInPage"

export function McasLoginTab() {
  const { t } = useTranslation()
  const status = useSetupStore((s) => s.status)
  const refresh = useSetupStore((s) => s.refresh)
  const [open, setOpen] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    refresh().then((s) => setFailed(!s))
  }, [refresh])

  const items = useMemo(() => (status?.requirements ?? []).filter(isSignInRequirement), [status])

  if (!status && !failed) return <FullscreenLoader variant="default" label={t("common.loading")} />

  const current = items.find((r) => r.id === open)
  if (current) return <McasSignInPage item={current} onBack={() => setOpen(null)} />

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
          <LGroup>
            {items.map((r) => {
              const word = statusWordOf(r)
              return (
                <SetupRow
                  key={r.id}
                  testID={`setup-row-${r.id}`}
                  icon="sign-in"
                  title={requirementTitle(t, r)}
                  status={word}
                  description={t("setup.summary.rows.signin.description")}
                  now={word === "broken" ? (requirementReason(t, r) ?? undefined) : undefined}
                  nowTone="broken"
                  action={{
                    label: t(word === "active" ? "setup.summary.actions.details" : "setup.summary.actions.configure"),
                    variant: word === "active" ? "sec" : "primary",
                    onPress: () => setOpen(r.id),
                  }}
                  onPress={() => setOpen(r.id)}
                />
              )
            })}
          </LGroup>
        )}
      </View>
    </Page>
  )
}
