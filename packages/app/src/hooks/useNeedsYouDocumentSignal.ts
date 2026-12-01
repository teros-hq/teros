/**
 * The browser tab says when Teros waits for you (ATTN-REQ-4): while N
 * conversations of the active workspace wait (a pending permission or form —
 * `externalActionRequested` on the channel in the chat store), the document
 * title reads "(N) Needs you · Teros" and every icon link points to the page's
 * icon with a small amber dot; both are put back when nothing waits.
 *
 * Web only. Mounted once, in NavbarShell, so both navbars have it.
 */
import { useEffect, useMemo } from "react"
import { useTranslation } from "react-i18next"
import { Platform } from "react-native"
import { colors as semanticColors } from "../components/mca/primitives/colors"
import { useChatStore } from "../store/chatStore"
import { useNavbarStore } from "../store/navbarStore"
import { useWorkspaceStore } from "../store/workspaceStore"

/** The icon the dot is drawn on (same origin, so the canvas stays readable). */
const ICON_SRC = "/icon-192.png"
/** The drawn icon's side (px). */
const ICON_SIZE = 64

/**
 * How many conversations of the active workspace wait for you: channels in the
 * chat store with `externalActionRequested` whose agent belongs to the active
 * workspace.
 * @spec ATTN-REQ-4
 */
export function useWaitingConversationCount(): number {
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const agents = useNavbarStore((s) => s.agents)
  const channels = useChatStore((s) => s.channels)
  return useMemo(() => {
    if (!workspaceId) return 0
    const own = new Set(agents.filter((a) => a.workspaceId === workspaceId).map((a) => a.agentId))
    return Object.values(channels).filter((ch) => ch.externalActionRequested && own.has(ch.agentId))
      .length
  }, [workspaceId, agents, channels])
}

/** The page's icon with an amber dot in its top-right corner, as a data URL. */
function drawDottedIcon(): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement("canvas")
      canvas.width = ICON_SIZE
      canvas.height = ICON_SIZE
      const ctx = canvas.getContext("2d")
      if (!ctx) return resolve(null)
      ctx.drawImage(img, 0, 0, ICON_SIZE, ICON_SIZE)
      const r = ICON_SIZE * 0.2
      const cx = ICON_SIZE - r - 2
      const cy = r + 2
      // The dot's gap is cut out of the icon, not painted around it.
      ctx.globalCompositeOperation = "destination-out"
      ctx.beginPath()
      ctx.arc(cx, cy, r + 4, 0, Math.PI * 2)
      ctx.fill()
      ctx.globalCompositeOperation = "source-over"
      ctx.fillStyle = semanticColors.amber
      ctx.beginPath()
      ctx.arc(cx, cy, r, 0, Math.PI * 2)
      ctx.fill()
      resolve(canvas.toDataURL("image/png"))
    }
    img.onerror = () => resolve(null)
    img.src = ICON_SRC
  })
}

/** @spec ATTN-REQ-4 */
export function useNeedsYouDocumentSignal(): void {
  const { t } = useTranslation()
  const count = useWaitingConversationCount()
  const label = t("attention.documentTitle")

  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined" || count === 0) return
    const title = document.title
    document.title = `(${count}) ${label}`
    return () => {
      document.title = title
    }
  }, [count, label])

  const waiting = count > 0
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined" || !waiting) return
    const links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'))
    const hrefs = links.map((l) => l.getAttribute("href"))
    let live = true
    drawDottedIcon().then((url) => {
      if (!live || !url) return
      for (const l of links) l.setAttribute("href", url)
    })
    return () => {
      live = false
      links.forEach((l, i) => {
        const href = hrefs[i]
        if (href === null) l.removeAttribute("href")
        else l.setAttribute("href", href)
      })
    }
  }, [waiting])
}
