import type React from "react"
import { View } from "react-native"
import { useColors } from "../../mca/primitives/useColors"
import { Ph } from "./Icon"
import { T } from "./Text"
import { WorkingDot } from "./WorkingDot"

export type ProgressRowState = "pending" | "running" | "done" | "failed" | "skipped"

export interface ProgressRowProps {
  label: string
  state: ProgressRowState
  amount?: string
  percent?: number | null
  right?: React.ReactNode
  testID?: string
}

export function ProgressRow({ label, state, amount, percent, right, testID }: ProgressRowProps) {
  const c = useColors()
  const fg = state === "pending" || state === "skipped" ? c.text3 : state === "failed" ? c.tint.r.tx : c.text
  const showBar = state === "running" && typeof percent === "number"
  return (
    <View style={{ gap: 6 }} testID={testID} accessibilityLabel={`${label} ${state}`}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 22 }}>
        <View style={{ width: 16, alignItems: "center" }}>
          {state === "running" ? (
            <WorkingDot size={8} />
          ) : state === "done" ? (
            <Ph name="check-circle" size={16} color={c.tint.g.tx} />
          ) : state === "failed" ? (
            <Ph name="x-circle" size={16} color={c.tint.r.tx} />
          ) : (
            <Ph name="circle" size={16} color={c.text3} />
          )}
        </View>
        <T step="sm" color={fg} style={{ flex: 1, minWidth: 0 }} numberOfLines={1}>
          {label}
        </T>
        {amount ? (
          <T step="code" tone="text2">
            {amount}
          </T>
        ) : null}
        {typeof percent === "number" && state === "running" ? (
          <T step="code" tone="text2" style={{ minWidth: 36, textAlign: "right" }}>
            {`${percent}%`}
          </T>
        ) : null}
        {right ?? null}
      </View>
      {showBar ? (
        <View style={{ height: 4, borderRadius: 2, backgroundColor: c.wash2, marginLeft: 26, overflow: "hidden" }}>
          <View style={{ width: `${Math.max(2, Math.min(100, percent ?? 0))}%`, height: 4, borderRadius: 2, backgroundColor: c.accent }} />
        </View>
      ) : null}
    </View>
  )
}
