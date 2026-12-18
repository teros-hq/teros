/**
 * What an Agent App requires of other apps, and the app linked to each
 * requirement. Teros links one only when the person installs the app and
 * the suggested app is the one candidate; a broken link is shown until they
 * change it.
 *
 * @spec AASTN-REQ-15
 * @spec APPDEP-REQ-7
 */

import { useTranslation } from "react-i18next"
import { View } from "react-native"
import type { AppRequirementView } from "../../services/AppApi"
import { AppSpinner } from "../ui"
import { Badge, Btn, Card, OptionRow, T } from "../ui/ds"

export interface AppBindingsProps {
  requirements: AppRequirementView[]
  canManage: boolean
  /** The requirement being saved, if any. */
  saving: string | null
  onBind: (requirement: string, targetAppId: string) => void
  onUnbind: (requirement: string) => void
  onOpenCatalog: (mcaId?: string) => void
}

export function AppBindings({
  requirements,
  canManage,
  saving,
  onBind,
  onUnbind,
  onOpenCatalog,
}: AppBindingsProps) {
  const { t } = useTranslation()

  return (
    <View style={{ gap: 12 }}>
      {requirements.map((r) => {
        const bound = r.binding
        const broken = bound?.problem ?? null
        const targetName = bound?.target?.name ?? bound?.targetAppId
        const busy = saving !== null
        return (
          <Card key={r.name} pad={16} style={{ gap: 12 }} testID={`app-binding-${r.name}`}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <T step="sm">{r.name}</T>
              <T step="12" tone="text3">
                {r.optional ? t("apps.bindingOptional") : t("apps.bindingRequired")}
              </T>
              {broken ? (
                <Badge tone="r" dot pill>
                  {t("apps.bindingBroken")}
                </Badge>
              ) : null}
              {saving === r.name ? <AppSpinner size="sm" variant="default" /> : null}
            </View>
            <T step="12" tone="text3">
              {t("apps.bindingNeeds", { tools: r.tools.join(", ") })}
            </T>

            {broken ? (
              <T step="sm" tone="text2" testID={`app-binding-${r.name}-problem`}>
                {t(`apps.bindingProblem.${broken}`, { name: targetName })} {t("apps.bindingBrokenHint")}
              </T>
            ) : !bound ? (
              <T step="sm" tone="text2">
                {t("apps.bindingUnbound")}
              </T>
            ) : null}

            {r.candidates.length > 0 ? (
              <View>
                {r.candidates.map((candidate) => {
                  const on = !broken && bound?.targetAppId === candidate.appId
                  return (
                    <OptionRow
                      key={candidate.appId}
                      on={on}
                      title={candidate.name}
                      sub={`${candidate.mcaId} · ${candidate.appId}`}
                      disabled={!canManage || busy}
                      testID={`app-binding-${r.name}-${candidate.appId}`}
                      onPress={() => {
                        if (!on) onBind(r.name, candidate.appId)
                      }}
                    />
                  )
                })}
              </View>
            ) : (
              <View style={{ gap: 10, alignItems: "flex-start" }}>
                <T step="sm" tone="text2">
                  {r.suggest
                    ? t("apps.bindingNoCandidatesSuggest", { app: r.suggestName ?? t("apps.bindingSuggestedApp") })
                    : t("apps.bindingNoCandidates")}
                </T>
                <Btn
                  variant="sec"
                  size="sm"
                  icon={r.suggest ? "download-simple" : "storefront"}
                  testID={`app-binding-${r.name}-install`}
                  onPress={() => onOpenCatalog(r.suggest)}
                >
                  {r.suggest
                    ? t("apps.bindingInstallSuggested", { app: r.suggestName ?? t("apps.bindingSuggestedApp") })
                    : t("apps.exploreCatalog")}
                </Btn>
              </View>
            )}

            {bound && canManage ? (
              <Btn
                variant="ghost"
                size="sm"
                icon="link-break"
                disabled={busy}
                testID={`app-binding-${r.name}-unbind`}
                onPress={() => onUnbind(r.name)}
                style={{ alignSelf: "flex-start" }}
              >
                {t("apps.bindingUnbind")}
              </Btn>
            ) : null}
            {!canManage ? (
              <T step="12" tone="text3">
                {t("apps.bindingCannotManage")}
              </T>
            ) : null}
          </Card>
        )
      })}
    </View>
  )
}
