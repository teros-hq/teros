/**
 * VoiceWave (web) — the live voice line of the recorder: three thin strokes
 * (white, Mint/200, a pale lilac) that breathe with the voice, the ends held
 * still. Port of the motion piece «03 · Nota de voz» (design-system app,
 * src/motion/pieces.jsx, by Relajaelcoco): there the amplitude came from a
 * simulated speech envelope; here it is the microphone level.
 *
 * `level` is the live input level, 0–1. Each stroke follows it with its own
 * smoothing (a fast attack, a slow release), so they move together but not as
 * one line. One requestAnimationFrame per instance, paths written straight to
 * the DOM: the parent's re-renders do not restart the motion. Reduced motion
 * draws the line still, scaled by the level.
 */
import { useEffect, useRef } from "react"

const W = 200
const H = 30
const N = 72

// [colour, stroke, opacity, [frequency, speed, weight][], attack, release]
const STROKES: [string, number, number, [number, number, number][], number, number][] = [
  [
    "#FFFFFF",
    2,
    1,
    [
      [1.5, 5.2, 0.9],
      [3.2, -3.6, 0.32],
    ],
    0.35,
    0.12,
  ],
  [
    "#1EFFCE",
    1.5,
    0.9,
    [
      [2.1, 4.1, 0.75],
      [0.9, -2.2, 0.3],
    ],
    0.25,
    0.09,
  ],
  [
    "#E7DCFF",
    1.25,
    0.6,
    [
      [1.05, -6.0, 0.8],
      [2.7, 2.9, 0.25],
    ],
    0.18,
    0.07,
  ],
]

function pathFor(t: number, amp: number, fr: [number, number, number][], k: number): string {
  const A = (H / 2 - 2) * amp
  let d = ""
  for (let i = 0; i <= N; i++) {
    const u = i / N
    const win = Math.sin(Math.PI * u) ** 2
    const y =
      H / 2 +
      A * win * fr.reduce((s, [f, v, a]) => s + a * Math.sin(2 * Math.PI * f * u + t * v + k), 0)
    d += `${i ? " L" : "M"}${(u * W).toFixed(1)} ${y.toFixed(2)}`
  }
  return d
}

export function VoiceWave({ level, live = true }: { level: number; live?: boolean }) {
  const paths = useRef<(SVGPathElement | null)[]>([])
  const levelRef = useRef(level)
  levelRef.current = live ? level : 0

  useEffect(() => {
    const still =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    const env = STROKES.map(() => 0)
    const t0 = performance.now()
    let raf = 0
    const frame = (now: number) => {
      const t = still ? 0 : (now - t0) / 1000
      STROKES.forEach(([, , , fr, attack, release], k) => {
        const target = levelRef.current
        env[k] += (target - env[k]) * (target > env[k] ? attack : release)
        // A floor keeps the line alive in silence; the power curve lifts quiet speech.
        const amp = 0.07 + 0.93 * Math.max(0, env[k]) ** 0.7
        paths.current[k]?.setAttribute("d", pathFor(t, amp, fr, k))
      })
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [])

  return (
    <svg
      data-testid="voice-wave"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      style={{ display: "block", width: "100%", height: H, overflow: "visible", minWidth: 60 }}
      aria-hidden
    >
      {STROKES.map(([c, sw, op], k) => (
        <path
          key={c}
          ref={(el) => {
            paths.current[k] = el
          }}
          d={pathFor(0, 0.07, STROKES[k][3], k)}
          fill="none"
          stroke={c}
          strokeWidth={sw}
          strokeOpacity={op}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  )
}
