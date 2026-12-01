import type { Requirement } from "@teros/shared"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { requirementTitle } from "../../components/setup/requirementText"
import { Btn, Card, Page, T, Tile } from "../../components/ui/ds"
import { useSetupStore } from "../../store/setupStore"
import { SetupRowBody } from "../SetupWindow/SetupRowBody"
import { StatusPill, statusWordOf } from "../SetupWindow/ui"

export function McasSignInPage({ item, onBack }: { item: Requirement; onBack: () => void }) {
  const { t } = useTranslation()
  const refresh = useSetupStore((s) => s.refresh)
  return (
    <Page padTop={0}>
      <View style={{ gap: 16 }} testID={`mcas-signin-${item.id}`}>
        <Btn size="sm" variant="ghost" icon="arrow-left" testID="mcas-signin-back" onPress={onBack} style={{ alignSelf: "flex-start" }}>
          {t("mca.status.tabLogin")}
        </Btn>
        <Card pad={20}>
          <View style={{ gap: 16 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <Tile sm icon="sign-in" style={{ borderRadius: 18 }} />
              <T step="base" style={{ flex: 1, minWidth: 120 }}>
                {requirementTitle(t, item)}
              </T>
              <StatusPill status={statusWordOf(item)} testID="mcas-signin-status" />
            </View>
            <SetupRowBody item={item} onSaved={() => void refresh()} />
          </View>
        </Card>
      </View>
    </Page>
  )
}
