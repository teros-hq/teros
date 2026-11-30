export const TAB_TITLE_KEEP = 40
export const TAB_MARKS_YIELD = 1000
export const TAB_FADE = 24

export function tabStripReveal(
  tabStart: number,
  tabEnd: number,
  viewWidth: number,
  scrollLeft: number,
  maxScroll: number,
  fade: number = TAB_FADE,
): number | null {
  const leftEdge = scrollLeft > 4 ? scrollLeft + fade : scrollLeft
  const rightEdge =
    scrollLeft >= maxScroll - 4 ? scrollLeft + viewWidth : scrollLeft + viewWidth - fade
  if (tabStart < leftEdge) return Math.max(0, tabStart - fade)
  if (tabEnd > rightEdge) return Math.min(maxScroll, tabEnd + fade - viewWidth)
  return null
}

export function measureTab(el: HTMLElement, windowId: string): { start: number; end: number } | null {
  const tab = Array.from(el.querySelectorAll<HTMLElement>("[data-tab]")).find(
    (candidate) => candidate.getAttribute("data-window-id") === windowId,
  )
  if (!tab) return null
  const rect = tab.getBoundingClientRect()
  const start = rect.left - el.getBoundingClientRect().left + el.scrollLeft
  return { start, end: start + rect.width }
}
