/**
 * HoldBtn (web) — the design system's HoldButton: what goes outside or cannot
 * be undone is held, never clicked. Colour fills the pill from left to right
 * with a soft front, and a blur wanders around its edges while it does.
 *
 *   <HoldBtn tone="send" onHold={send}>Hold to send it</HoldBtn>
 */
import type React from "react"
import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { colors as semantic } from "../../mca/primitives/colors"
import { FONT_SANS } from "../../mca/primitives/fonts"
import { useColors } from "../../mca/primitives/useColors"
import { HINT_MS, HOLD_MS, type HoldBtnProps, REST_MS, TAP_MS } from "./HoldBtn.types"

const CSS = `
.hbtn{position:relative;flex:1;min-width:0;display:inline-grid;place-items:center;isolation:isolate;margin:0;border:0;border-radius:999px;background:var(--hb-bg);color:var(--hb-ink);font-weight:400;line-height:1;cursor:pointer;outline:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;touch-action:manipulation;max-width:100%;transition:transform .16s cubic-bezier(.23,1,.32,1),box-shadow .7s}
.hbtn--sm{height:28px;padding:0 12px;font-size:12px}
.hbtn--md{height:36px;padding:0 16px;font-size:14px}
.hbtn:disabled{opacity:.5;cursor:default}
.hbtn:focus-visible{outline:2px solid color-mix(in srgb,var(--hb-fill) 55%,transparent);outline-offset:3px}
.hbtn[data-phase=holding],.hbtn[data-phase=done]{box-shadow:0 10px 32px -6px color-mix(in srgb,var(--hb-fill) 70%,transparent)}
.hbtn__label{position:relative;z-index:2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.hbtn__fill{position:absolute;inset:0;z-index:3;display:grid;place-items:center;padding:inherit;border-radius:999px;background:var(--hb-fill);color:#fff;pointer-events:none;-webkit-mask-image:linear-gradient(transparent,transparent);mask-image:linear-gradient(transparent,transparent)}
.hbtn__smoke{position:absolute;inset:-24px;z-index:1;pointer-events:none;opacity:0}
.hbtn__smoke>i{position:absolute;inset:24px;border-radius:999px;background:var(--hb-fill)}
.hbtn__smoke>i:nth-child(1){filter:blur(5px);opacity:.55}
.hbtn__smoke>i:nth-child(2){filter:blur(10px);opacity:.4}
.hbtn__smoke>i:nth-child(3){filter:blur(16px);opacity:.28}
@media (prefers-reduced-motion:no-preference){.hbtn[data-phase=holding]{transform:scale(.97)}}
@media (prefers-reduced-motion:reduce){.hbtn__smoke{display:none}}
`

let installed = false
function install() {
  if (installed || typeof document === "undefined") return
  installed = true
  const el = document.createElement("style")
  el.setAttribute("data-hold-btn", "")
  el.textContent = CSS
  document.head.appendChild(el)
}

const RELEASE_MS = 700
/** Width of the soft front, in hundredths of the button. */
const FRONT = 22

type Phase = "idle" | "holding" | "done"

const mask = (el: HTMLElement, value: string) => {
  el.style.webkitMaskImage = value
  el.style.maskImage = value
}

/** The colour and the blur at one moment. `p` goes from 0 to 1. */
function paint(fill: HTMLElement, smoke: HTMLElement, p: number, seconds: number, live: boolean) {
  const x = p * (100 + FRONT) - FRONT
  const front =
    p >= 0.995
      ? "none"
      : `linear-gradient(90deg,#000 0%,#000 ${x.toFixed(1)}%,transparent ${(x + FRONT).toFixed(1)}%)`
  mask(fill, p === 0 ? "linear-gradient(transparent,transparent)" : front)
  smoke.style.opacity = String(live ? Math.min(1, p * 3) : p * 0.35)
  const left = 50 + 32 * Math.sin(seconds * 0.8) + 10 * Math.sin(seconds * 2.1)
  const top = 50 + 30 * Math.cos(seconds * 1.1)
  mask(
    smoke,
    `radial-gradient(circle at ${left.toFixed(1)}% ${top.toFixed(1)}%,#000 0%,#000 30%,transparent 70%)`,
  )
  for (const layer of Array.from(smoke.children)) mask(layer as HTMLElement, front)
}

/** Fills while `phase` is holding, empties slowly when it stops. */
function useFill(phase: Phase) {
  const fill = useRef<HTMLSpanElement>(null)
  const smoke = useRef<HTMLSpanElement>(null)
  const at = useRef(0)
  useEffect(() => {
    const from = at.current
    const start = performance.now()
    let frame = 0
    const step = (now: number) => {
      if (!fill.current || !smoke.current) return
      const passed = now - start
      at.current =
        phase === "idle"
          ? Math.max(0, from * (1 - passed / RELEASE_MS) ** 3)
          : Math.min(1, from + (1 - from) * (passed / HOLD_MS))
      if (phase === "done") at.current = 1
      if (phase === "idle" && passed >= RELEASE_MS) at.current = 0
      paint(fill.current, smoke.current, at.current, now / 1000, phase === "holding")
      const moving = phase === "holding" || (phase === "idle" && at.current > 0)
      if (moving) frame = requestAnimationFrame(step)
    }
    if (phase !== "idle" || from > 0) frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [phase])
  return { fill, smoke }
}

/** @spec WAIT-REQ-10 */
export function HoldBtn({
  children,
  onHold,
  tone,
  size = "md",
  disabled,
  style,
  testID,
}: HoldBtnProps) {
  install()
  const c = useColors()
  const { t } = useTranslation()
  const [phase, setPhase] = useState<Phase>("idle")
  const [hint, setHint] = useState(false)
  const started = useRef<number | null>(null)
  const { fill, smoke } = useFill(phase)
  const act = useRef(onHold)
  act.current = onHold

  const begin = () => {
    if (disabled || phase !== "idle") return
    started.current = Date.now()
    setHint(false)
    setPhase("holding")
  }
  const stop = useCallback((cancelled: boolean) => {
    if (started.current === null) return
    if (!cancelled && Date.now() - started.current < TAP_MS) setHint(true)
    started.current = null
    setPhase("idle")
  }, [])

  useEffect(() => {
    if (phase === "idle") return
    if (phase === "done") {
      const rest = setTimeout(() => setPhase("idle"), REST_MS)
      return () => clearTimeout(rest)
    }
    const end = setTimeout(() => {
      started.current = null
      setPhase("done")
      act.current()
    }, HOLD_MS)
    const cancel = () => stop(true)
    window.addEventListener("blur", cancel)
    document.addEventListener("visibilitychange", cancel)
    return () => {
      clearTimeout(end)
      window.removeEventListener("blur", cancel)
      document.removeEventListener("visibilitychange", cancel)
    }
  }, [phase, stop])

  useEffect(() => {
    if (!hint) return
    const gone = setTimeout(() => setHint(false), HINT_MS)
    return () => clearTimeout(gone)
  }, [hint])

  const isKey = (e: React.KeyboardEvent) => e.key === " " || e.key === "Enter"
  return (
    <span
      style={{
        position: "relative",
        display: "inline-flex",
        maxWidth: "100%",
        ...(style as object),
      }}
    >
      <button
        type="button"
        data-testid={testID}
        data-phase={phase}
        disabled={disabled}
        aria-description={t("hold.how")}
        className={`hbtn hbtn--${size}`}
        style={
          {
            "--hb-bg": c.inkPill,
            "--hb-ink": c.inkPillText,
            "--hb-fill": tone === "destroy" ? semantic.red : semantic.purple300,
            fontFamily: FONT_SANS,
          } as React.CSSProperties
        }
        onPointerDown={(e) => {
          if (e.button === 0) begin()
        }}
        onPointerUp={() => stop(false)}
        onPointerLeave={() => stop(true)}
        onPointerCancel={() => stop(true)}
        onContextMenu={(e) => e.preventDefault()}
        onBlur={() => stop(true)}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") stop(true)
          if (!isKey(e)) return
          e.preventDefault()
          if (!e.repeat) begin()
        }}
        onKeyUp={(e) => {
          if (!isKey(e)) return
          e.preventDefault()
          stop(false)
        }}
      >
        <span className="hbtn__smoke" ref={smoke} aria-hidden>
          <i />
          <i />
          <i />
        </span>
        <span className="hbtn__label">{children}</span>
        <span className="hbtn__fill" ref={fill} aria-hidden>
          <span className="hbtn__label">{children}</span>
        </span>
      </button>
      {hint ? (
        <span
          role="status"
          style={{
            position: "absolute",
            bottom: "calc(100% + 8px)",
            left: 0,
            zIndex: 10,
            padding: "6px 12px",
            borderRadius: 10,
            background: c.inkPill,
            color: c.inkPillText,
            fontFamily: FONT_SANS,
            fontSize: 13,
            whiteSpace: "nowrap",
            pointerEvents: "none",
          }}
        >
          {t("hold.hint")}
        </span>
      ) : null}
    </span>
  )
}
