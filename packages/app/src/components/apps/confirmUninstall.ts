import type { TFunction } from "i18next"
import type { AppApi } from "../../services/AppApi"
import { askToConfirm } from "./askToConfirm"

export async function confirmUninstall(
  api: Pick<AppApi, "listDependents">,
  app: { appId: string; name: string },
  t: TFunction,
  alwaysAsk: boolean,
): Promise<{ go: boolean; force: boolean }> {
  const dependents = await api
    .listDependents(app.appId)
    .then((r) => r.dependents)
    .catch(() => [])
  if (dependents.length > 0) {
    const go = await askToConfirm(
      t("apps.uninstallApp"),
      t("apps.uninstallDependentsMessage", {
        name: app.name,
        dependents: dependents.map((d) => d.name).join(", "),
        count: dependents.length,
        defaultValue:
          "{{dependents}} needs \"{{name}}\" and will stop working properly without it. Uninstall \"{{name}}\" anyway?",
      }),
      t("apps.uninstall"),
      t("common.cancel"),
    )
    return { go, force: go }
  }
  if (!alwaysAsk) return { go: true, force: false }
  const go = await askToConfirm(
    t("apps.uninstallApp"),
    t("apps.uninstallConfirmMessage", { name: app.name }),
    t("apps.uninstall"),
    t("common.cancel"),
  )
  return { go, force: false }
}
