/**
 * Native placeholder: Agent App UI mounts on the web only in this version.
 *
 * @spec AAUI-REQ-5
 */

import React from "react"
import { View } from "react-native"
import { useTranslation } from "react-i18next"
import { T } from "../ui/ds"
import type { AgentAppSurfaceProps } from "./types"

export function AgentAppSurface(_props: AgentAppSurfaceProps) {
  const { t } = useTranslation()
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
      <T step="sm" tone="text3">
        {t("agentAppUi.webOnly", { defaultValue: "This app view is available on the web." })}
      </T>
    </View>
  )
}
