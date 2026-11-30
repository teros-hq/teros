import type { ReactNode } from "react"
import { View } from "react-native"
import { T } from "../../components/ui/ds"

export function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={{ gap: 6, minWidth: 0 }}>
      <T step="codenote" tone="text3">
        {label}
      </T>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>{children}</View>
    </View>
  )
}
