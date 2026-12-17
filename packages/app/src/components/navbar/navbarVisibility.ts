/**
 * Hiding the navbar completely (web, desktop widths): the ⌘B shortcut and the
 * peek — a hidden navbar that slides over the content while the pointer is at
 * the left edge of the screen.
 *
 * @spec NAV-REQ-27, NAV-REQ-28
 */
import { useCallback, useEffect, useRef, useState } from "react"
import { Platform } from "react-native"
import { useNavbarStore } from "../../store/navbarStore"
import { isMac } from "../workspace/floating/useFloatShortcut"

/** Resting this long on the screen edge opens the peek: crossing it does not. */
export const PEEK_OPEN_MS = 120
/** The pointer may leave the peek this long before it closes. */
export const PEEK_CLOSE_MS = 250
/** How far past the navbar still counts as being on it. */
const PEEK_SLACK = 16
/** Wider than the zone where a drag hides the navbar. */
const EDGE_ZONE = 40

type KeyLike = Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">

/** ⌘B on a Mac, Ctrl+B elsewhere. */
export function isNavbarShortcut(event: KeyLike, mac: boolean): boolean {
  if (event.code !== "KeyB" || event.shiftKey || event.altKey) return false
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
}

/**
 * Listens in the capture phase: RN-web's text inputs stop their keys from
 * bubbling, and the person is usually in one (the composer). No editor of the
 * page itself has bold; the ones that do live in iframes and keep their keys.
 * @spec NAV-REQ-27
 */
export function useNavbarShortcut(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || Platform.OS !== "web") return
    const mac = isMac()
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || !isNavbarShortcut(event, mac)) return
      event.preventDefault()
      useNavbarStore.getState().toggleHidden()
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [enabled])
}

/**
 * The peek of a hidden navbar. `hold` keeps it open while one of its menus is:
 * they float outside its box.
 * @spec NAV-REQ-28
 */
export function useNavbarPeek({ hidden, width, hold }: { hidden: boolean; width: number; hold: boolean }) {
  const [peeking, setPeeking] = useState(false)
  // Only the peek slides: hiding a docked navbar is immediate.
  const [slides, setSlides] = useState(false)
  const opening = useRef<ReturnType<typeof setTimeout> | null>(null)

  const cancelOpen = useCallback(() => {
    if (opening.current) clearTimeout(opening.current)
    opening.current = null
  }, [])
  const open = useCallback(() => {
    cancelOpen()
    setPeeking(true)
    setSlides(true)
  }, [cancelOpen])
  // A drag that just hid the navbar ends on the very edge that opens the peek:
  // it waits until the pointer has been elsewhere.
  const hushed = useRef(false)
  const hush = useCallback(() => {
    hushed.current = true
  }, [])
  useEffect(() => {
    if (!hidden || typeof document === "undefined") return
    const onMove = (event: MouseEvent) => {
      if (event.clientX > EDGE_ZONE) hushed.current = false
    }
    document.addEventListener("mousemove", onMove, true)
    return () => document.removeEventListener("mousemove", onMove, true)
  }, [hidden])

  const openSoon = useCallback(() => {
    if (hushed.current) return
    cancelOpen()
    opening.current = setTimeout(open, PEEK_OPEN_MS)
  }, [cancelOpen, open])
  const close = useCallback(() => setPeeking(false), [])

  useEffect(() => cancelOpen, [cancelOpen])
  // Shown for good (or hidden again): no peek is left over.
  useEffect(() => {
    cancelOpen()
    setPeeking(false)
    setSlides(false)
  }, [hidden, cancelOpen])

  useEffect(() => {
    if (!peeking || hold || typeof document === "undefined") return
    let closing: ReturnType<typeof setTimeout> | null = null
    const stay = () => {
      if (closing) clearTimeout(closing)
      closing = null
    }
    // `mouseover` too: entering an iframe (a terminal, an app) gives the page
    // that event and no more `mousemove`.
    const onPointer = (event: MouseEvent) => {
      if (event.clientX <= width + PEEK_SLACK) stay()
      else if (!closing) closing = setTimeout(close, PEEK_CLOSE_MS)
    }
    document.addEventListener("mousemove", onPointer, true)
    document.addEventListener("mouseover", onPointer, true)
    return () => {
      stay()
      document.removeEventListener("mousemove", onPointer, true)
      document.removeEventListener("mouseover", onPointer, true)
    }
  }, [peeking, hold, width, close])

  return { peeking: hidden && peeking, slides, open, openSoon, cancelOpen, close, hush }
}
