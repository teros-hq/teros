import type { TFunction } from "i18next"
import type { AppApi } from "../../services/AppApi"
import type { AskToConfirm } from "./useConfirmDialog"

async function displayName(api: Pick<AppApi, "getCatalogMca">, mcaId: string | undefined, fallback: string): Promise<string> {
  if (!mcaId) return fallback
  return api
    .getCatalogMca(mcaId)
    .then((r) => r.mca.name || fallback)
    .catch(() => fallback)
}

export async function confirmUninstall(
  api: Pick<AppApi, "listDependents" | "getCatalogMca">,
  app: { appId: string; name: string; mcaId?: string },
  t: TFunction,
  alwaysAsk: boolean,
  ask: AskToConfirm,
): Promise<{ go: boolean; force: boolean }> {
  const dependents = await api
    .listDependents(app.appId)
    .then((r) => r.dependents)
    .catch(() => [])
  if (dependents.length > 0) {
    const [name, ...names] = await Promise.all([
      displayName(api, app.mcaId, app.name),
      ...dependents.map((d) => displayName(api, d.mcaId, d.name)),
    ])
    const go = await ask({
      title: t("apps.uninstallAppNamed", { name, defaultValue: "Uninstall {{name}}?" }),
      body: t("apps.uninstallDependentsMessage", {
        name,
        dependents: [...new Set(names)].join(", "),
        count: names.length,
        defaultValue:
          "{{dependents}} needs \"{{name}}\" and will stop working properly without it. Uninstall \"{{name}}\" anyway?",
      }),
      confirmLabel: t("apps.uninstall"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    })
    return { go, force: go }
  }
  if (!alwaysAsk) return { go: true, force: false }
  const go = await ask({
    title: t("apps.uninstallApp"),
    body: t("apps.uninstallConfirmMessage", { name: app.name }),
    confirmLabel: t("apps.uninstall"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  })
  return { go, force: false }
}
