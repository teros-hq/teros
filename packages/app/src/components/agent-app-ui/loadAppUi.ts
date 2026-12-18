/**
 * Load an Agent App's UI: its manifest `ui` section and web build from
 * `app.get-ui`, checked against the manifest's integrity before anything is
 * mounted, and its tools (names, visibility and annotations) for the bridge's policy.
 *
 * @spec AAUI-REQ-1, AAUI-REQ-3, AAUI-REQ-4
 */

import { useEffect, useState } from "react"
import { verifyUiArtifacts, type BridgeToolInfo } from "@agentapps/ui-runtime-web"
import type { AppUiManifest, AppUiResponse, ToolData } from "../../services/AppApi"
import { getTerosClient } from "../../services/terosClientSingleton"

export interface LoadedAppUi {
  appId: string
  name: string
  /** The workspace the app is installed in. @spec AAWORK-REQ-5 */
  workspaceId: string
  /** The app's icon (a data URI), when its Station serves one. @spec AAUI-REQ-8 */
  icon?: string
  ui: AppUiManifest
  /** The verified web entry. */
  build: string
  tools: BridgeToolInfo[]
}

export type AppUiState =
  | { status: "loading" }
  | { status: "ready"; app: LoadedAppUi }
  | { status: "none" }
  | { status: "error"; message: string }

/** The web entry's path relative to `ui/` (`ui/web` + `index.js` → `web/index.js`). */
export function webEntryPath(ui: AppUiManifest): string | null {
  const web = ui.artifacts?.web
  if (!web?.path || !web.entry) return null
  const dir = web.path.replace(/^ui\/?/, "").replace(/\/+$/, "")
  return `${dir ? `${dir}/` : ""}${web.entry}`
}

/** Check a fetched UI and return its build; throws when it may not be mounted. @spec AAUI-REQ-4 */
export async function verifiedBuild(response: Pick<AppUiResponse, "ui" | "files">): Promise<string> {
  const ui = response.ui
  if (!ui) throw new Error("This app has no UI")
  const entry = webEntryPath(ui)
  const integrityJson = response.files["integrity.json"]
  const build = entry ? response.files[entry] : undefined
  if (!entry || integrityJson === undefined || build === undefined) {
    throw new Error("The app's Station did not serve its UI files")
  }
  await verifyUiArtifacts({ manifestIntegrity: ui.integrity, integrityJson, files: { [entry]: build } })
  return build
}

/** The bridge's view of the app's tools: UI-only ones included, with who may call each. @spec AAUI-REQ-3 */
export function bridgeTools(tools: ToolData[]): BridgeToolInfo[] {
  return tools.map((t) => ({
    name: t.name,
    ...(t.visibility ? { visibility: t.visibility } : {}),
    ...(t.annotations ? { annotations: t.annotations as BridgeToolInfo["annotations"] } : {}),
  }))
}

const cache = new Map<string, Promise<LoadedAppUi | null>>()

/** Fetch, check and shape one app's UI; null when it has none. @spec AAUI-REQ-1, AAUI-REQ-3 */
export async function loadAppUi(appId: string): Promise<LoadedAppUi | null> {
  const client = getTerosClient()
  const [response, listed] = await Promise.all([
    client.app.getUi(appId),
    client.app.listTools(appId, undefined, { forUi: true }).catch(() => ({ tools: [] as ToolData[] })),
  ])
  if (!response.ui) return null
  const build = await verifiedBuild(response)
  return {
    appId,
    name: response.name,
    workspaceId: response.workspaceId,
    ...(response.icon ? { icon: response.icon } : {}),
    ui: response.ui,
    build,
    tools: bridgeTools(listed.tools),
  }
}

/** The app's UI, loaded once per app for the session (a failed load is retried next time). */
export function useAgentAppUi(appId: string): AppUiState {
  const [state, setState] = useState<AppUiState>({ status: "loading" })
  useEffect(() => {
    let live = true
    setState({ status: "loading" })
    let pending = cache.get(appId)
    if (!pending) {
      pending = loadAppUi(appId)
      cache.set(appId, pending)
      pending.catch(() => cache.delete(appId))
    }
    pending.then(
      (app) => live && setState(app ? { status: "ready", app } : { status: "none" }),
      (err: unknown) =>
        live && setState({ status: "error", message: err instanceof Error ? err.message : String(err) }),
    )
    return () => {
      live = false
    }
  }, [appId])
  return state
}
