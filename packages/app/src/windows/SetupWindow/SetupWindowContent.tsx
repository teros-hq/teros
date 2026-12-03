import { Suspense, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { FullscreenLoader } from "../../components/ui"
import { Note, Page, PageHead } from "../../components/ui/ds"
import { lazyWithRetry } from "../../lib/lazyWithRetry"
import { useSetupStore } from "../../store/setupStore"
import { type LayoutNode, useTilingStore } from "../../store/tilingStore"
import type { SetupWindowProps } from "./definition"
import SummaryPage from "./pages/SummaryPage"
import type { SetupPageId, SetupPageProps } from "./pages/types"

type Props = SetupWindowProps & { windowId: string }

type DetailPageId = Exclude<SetupPageId, "summary">

const PAGES: Record<DetailPageId, React.ComponentType<SetupPageProps>> = {
  memory: lazyWithRetry(() => import("./pages/MemoryPage")),
  voice: lazyWithRetry(() => import("./pages/VoicePage")),
  mail: lazyWithRetry(() => import("./pages/MailPage")),
  privacy: lazyWithRetry(() => import("./pages/PrivacyPage")),
  runtime: lazyWithRetry(() => import("./pages/RuntimePage")),
  updates: lazyWithRetry(() => import("./pages/UpdatesPage")),
}

const FOCUS_PAGE: Record<string, DetailPageId> = {
  memory: "memory",
  "voice.notes": "voice",
  voice: "voice",
  email: "mail",
  mail: "mail",
  privacy: "privacy",
  telemetry: "privacy",
  updates: "updates",
}

function shownIn(node: LayoutNode | null, windowId: string): boolean {
  if (!node) return false
  if (node.type === "container") return node.activeWindowId === windowId
  return shownIn(node.first, windowId) || shownIn(node.second, windowId)
}

type Route = { page: SetupPageId; params?: Record<string, string> }

function routeOf(page: string | undefined, focus: string | undefined, params: Record<string, string> | undefined): Route {
  const target = page && page !== "summary" && page in PAGES ? (page as DetailPageId) : !page && focus ? FOCUS_PAGE[focus] : undefined
  return target ? { page: target, ...(params ? { params } : {}) } : { page: "summary" }
}

function isSummaryEntry(entry: { type: string; props: Record<string, any> } | undefined): boolean {
  return !!entry && entry.type === "setup" && routeOf(entry.props.page, entry.props.focus, undefined).page === "summary"
}

export function SetupWindowContent({ focus, page, windowId, ...rest }: Props) {
  const { t } = useTranslation()
  const status = useSetupStore((s) => s.status)
  const refresh = useSetupStore((s) => s.refresh)
  const params = (rest as { params?: Record<string, string> }).params
  const route = routeOf(page, focus, params)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    refresh().then((s) => {
      if (!s) setError("unreachable")
    })
  }, [refresh])

  const onSummary = route.page === "summary"
  const wasSummary = useRef(onSummary)
  useEffect(() => {
    if (onSummary && !wasSummary.current) void refresh()
    wasSummary.current = onSummary
  }, [onSummary, refresh])

  const shown = useTilingStore((s) => shownIn(s.layout, windowId))
  const wasShown = useRef(shown)
  useEffect(() => {
    if (shown && !wasShown.current) void refresh()
    wasShown.current = shown
  }, [shown, refresh])

  const navigate = (next: SetupPageId, nextParams?: Record<string, string>) =>
    useTilingStore
      .getState()
      .replaceWindow(windowId, "setup", next === "summary" ? {} : { page: next, ...(nextParams ? { params: nextParams } : {}) })
  const back = () => {
    const store = useTilingStore.getState()
    const w = store.windows[windowId]
    const index = w?.historyIndex ?? 0
    if (w && index > 0 && isSummaryEntry(w.history?.[index - 1])) store.navigateBack(windowId)
    else store.replaceWindow(windowId, "setup", {})
  }

  if (route.page !== "summary") {
    const Detail = PAGES[route.page]
    return (
      <View style={{ flex: 1 }} testID={`setup-page-${route.page}`}>
        <Suspense fallback={<FullscreenLoader />}>
          <Detail onBack={back} onNavigate={navigate} params={route.params} />
        </Suspense>
      </View>
    )
  }

  if (!status && !error) return <FullscreenLoader />

  if (!status) {
    return (
      <Page narrow>
        <PageHead title={t("setup.title")} />
        <Note tone="red" icon="warning-circle">
          {t("setup.loadFailed", { message: error })}
        </Note>
      </Page>
    )
  }

  return <SummaryPage status={status} focus={focus} onNavigate={navigate} onRefresh={() => void refresh()} />
}
