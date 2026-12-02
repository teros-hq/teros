/**
 * AgentHeader — Avatar + contextual quote, shown below the progress bar.
 *
 * Extracted from OnboardingWizard for clarity. Reads as the prototype's
 * "Iria · Personal Assistant" row: a 36px disc, the name in text and the
 * quote in text3.
 */

import { Avatar } from "../Avatar"
import React from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { useColors } from "../mca/primitives/useColors"
import { T } from "../ui/ds"
import { type OnboardingStepId, STEP_COPY } from "./onboardingSteps"

interface AgentHeaderProps {
  agentName: string
  avatarUrl?: string
  /** Step of the run; its quote comes from STEP_COPY (spec ONB). */
  stepId: OnboardingStepId
}

/** The agent in the onboarding header: the shared Avatar (DS brand ring), not a ring of its own. */
function AgentAvatar({ avatarUrl, name }: { avatarUrl?: string; name: string }) {
  return <Avatar name={name} imageUrl={avatarUrl} size={36} isAgent />
}

export function AgentHeader({ agentName, avatarUrl, stepId }: AgentHeaderProps) {
  const { t } = useTranslation()
  const c = useColors()
  const quoteKey = STEP_COPY[stepId].quoteKey
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 28,
        paddingVertical: 14,
        marginTop: 14,
        borderBottomWidth: 1,
        borderBottomColor: c.border,
      }}
    >
      <AgentAvatar avatarUrl={avatarUrl} name={agentName} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <T step="sm">{agentName}</T>
        <T step="12" tone="text3" style={{ fontStyle: "italic" }}>
          {quoteKey ? t(quoteKey) : ""}
        </T>
      </View>
    </View>
  )
}
