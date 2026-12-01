/** TerosThinking (native) — a still violet dot; the animated canvas is web-only (TerosThinking.web.tsx). */
import React from "react"
import { View } from "react-native"

export function TerosThinking({ size = 18 }: { size?: number; [k: string]: unknown }) {
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: "#9C6BFF" }} />
    </View>
  )
}
