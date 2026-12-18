/**
 * The content of an Agent App window: the app's verified UI, mounted as the
 * window the manifest names.
 *
 * @spec AAUI-REQ-4, AAUI-REQ-6, AAWORK-REQ-5
 */

import type { WorkTarget } from "@teros/shared"
import React, { Suspense, useCallback, useMemo, useState } from "react"
import { ActivityIndicator, View } from "react-native"
import { useTranslation } from "react-i18next"
import { AgentAppSurface } from "../../components/agent-app-ui/AgentAppSurface"
import { useAgentAppUi } from "../../components/agent-app-ui/loadAppUi"
import { useColors } from "../../components/mca/primitives/useColors"
import { Note, T } from "../../components/ui/ds"
import { lazyWithRetry } from "../../lib/lazyWithRetry"
import { useTilingStore } from "../../store/tilingStore"
import type { AgentAppWindowProps } from "./definition"

/** Loaded with the first link: it brings the task window and the decision card. */
const WorkPanel = lazyWithRetry(() => import("./WorkPanel"))

interface Props extends AgentAppWindowProps {
  windowId: string
}

export function AgentAppWindowContent({ windowId, appId, window: windowName, props }: Props) {
  const { t } = useTranslation()
  const c = useColors()
  const state = useAgentAppUi(appId)
  const openWindow = useTilingStore((s) => s.openWindow)
  const [work, setWork] = useState<WorkTarget | null>(null)
  const closeWork = useCallback(() => setWork(null), [])
  const mount = useMemo(
    () => ({ kind: "window" as const, component: windowName, props: props ?? {} }),
    [windowName, props],
  )

  const app = state.status === "ready" ? state.app : null
  const onOpenWindow = useCallback(
    (name: string, nextProps: Record<string, unknown>) => {
      if (!app) return
      const declared = app.ui.windows?.find((w) => w.name === name)
      if (!declared) return
      openWindow(
        "agent-app",
        { appId, window: name, props: nextProps, title: declared.title, appName: app.name },
        false,
        windowId,
      )
    },
    [app, appId, openWindow, windowId],
  )

  if (state.status === "loading") {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: c.bgSheet }}>
        <ActivityIndicator color={c.accent} />
      </View>
    )
  }
  if (state.status !== "ready") {
    const message =
      state.status === "none"
        ? t("agentAppUi.noUi", { defaultValue: "This app has no UI, or its Station is not answering." })
        : t("agentAppUi.loadFailed", {
            defaultValue: "The app's UI was not mounted: {{message}}",
            message: state.message,
          })
    return (
      <View style={{ flex: 1, padding: 24, backgroundColor: c.bgSheet }}>
        <Note tone="red" icon="warning-circle">{message}</Note>
      </View>
    )
  }
  if (!state.app.ui.windows?.some((w) => w.name === windowName)) {
    return (
      <View style={{ flex: 1, padding: 24, backgroundColor: c.bgSheet }}>
        <T step="sm" tone="text3">
          {t("agentAppUi.unknownWindow", {
            defaultValue: "{{app}} has no window named {{window}}.",
            app: state.app.name,
            window: windowName,
          })}
        </T>
      </View>
    )
  }
  return (
    <View style={{ flex: 1, backgroundColor: c.bgSheet }}>
      <AgentAppSurface app={state.app} mount={mount} onOpenWindow={onOpenWindow} onOpenWork={setWork} covered={!!work} />
      {work ? (
        <Suspense fallback={null}>
          <WorkPanel
            key={`${work.kind}:${work.id}`}
            target={work}
            appName={state.app.name}
            windowId={windowId}
            onClose={closeWork}
          />
        </Suspense>
      ) : null}
    </View>
  )
}
