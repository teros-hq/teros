import { useEffect, useState } from "react"
import { Trans, useTranslation } from "react-i18next"
import { Linking, Pressable, View } from "react-native"
import { useEdition } from "../../../config/edition"
import { LICENSE_URL } from "../../../config/legal"
import { getTerosClient } from "../../../services/terosClientSingleton"
import { useAuthStore } from "../../../store/authStore"
import { useToast } from "../../Toast"
import { useColors } from "../../mca/primitives/useColors"
import { Badge, Check, Ph, T } from "../../ui/ds"
import type { StepFooterConfig } from "../StepFooter"

const BETA_ICONS = ["shuffle", "warning-diamond", "bug", "chat-teardrop-text"]
const SELF_HOSTED_ICONS = ["hard-drives", "scales", "bug", "database"]

interface TermsStepProps {
  userName?: string
  setFooterConfig: (config: StepFooterConfig) => void
  registerContinueHandler: (handler: () => void) => void
  onComplete: () => void
}

export function TermsStep({ userName, setFooterConfig, registerContinueHandler, onComplete }: TermsStepProps) {
  const { t } = useTranslation()
  const c = useColors()
  const toast = useToast()
  const selfHosted = useEdition() === "self-hosted"
  const updateProfile = useAuthStore((s) => s.updateProfile)
  const [accepted, setAccepted] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const accept = async () => {
      if (!accepted) return
      setSaving(true)
      try {
        await getTerosClient().send("profile", "accept-terms", {})
        updateProfile({ termsAcceptedAt: new Date().toISOString() })
        onComplete()
      } catch {
        toast.error(t("auth.error"), t("auth.couldNotSavePreferences"))
      } finally {
        setSaving(false)
      }
    }
    setFooterConfig({
      showBack: false,
      showSkip: false,
      continueLabel: t("auth.getStarted"),
      continueDisabled: !accepted || saving,
      continueDisabledReason: accepted ? undefined : t("onboarding.acceptToContinue"),
    })
    registerContinueHandler(() => void accept())
  }, [setFooterConfig, registerContinueHandler, onComplete, t, accepted, saving, updateProfile, toast])

  const facts = selfHosted
    ? [t("auth.selfHostedNotice1"), t("auth.selfHostedNotice2"), t("auth.selfHostedNotice3"), t("auth.selfHostedNotice4")]
    : [t("auth.betaNotice1"), t("auth.betaNotice2"), t("auth.betaNotice3"), t("auth.betaNotice4")]
  const icons = selfHosted ? SELF_HOSTED_ICONS : BETA_ICONS

  return (
    <View style={{ gap: 20, paddingTop: 8 }} testID="onboarding-terms">
      <View style={{ gap: 14, alignItems: "flex-start" }}>
        <Badge tone="m" pill icon={selfHosted ? "hard-drives" : "flask"} cap style={{ height: 26, paddingHorizontal: 11 }}>
          {selfHosted ? t("auth.selfHosted") : t("auth.privateBeta")}
        </Badge>
        <View style={{ gap: 8 }}>
          <T step="2xl" style={{ fontSize: 30, lineHeight: 34 }}>
            {userName ? t("auth.welcomeUser", { name: userName }) : t("auth.welcome")}
          </T>
          <T step="sm" tone="text2" style={{ lineHeight: 19 }}>
            {selfHosted ? t("auth.selfHostedLead") : t("auth.notProductionReady")}
          </T>
        </View>
      </View>

      <View style={{ borderRadius: 16, borderWidth: 1, borderColor: c.border, overflow: "hidden" }}>
        {facts.map((fact, i) => (
          <View
            key={fact}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              paddingVertical: 12,
              paddingHorizontal: 16,
              borderTopWidth: i > 0 ? 1 : 0,
              borderTopColor: c.border,
            }}
          >
            <Ph name={icons[i] ?? "info"} size={16} color={c.text3} />
            <T step="sm" style={{ flex: 1, lineHeight: 19 }}>
              {fact}
            </T>
          </View>
        ))}
      </View>

      <Pressable
        onPress={() => setAccepted((v) => !v)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: accepted }}
        testID="welcome-terms"
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "flex-start", gap: 12, opacity: pressed ? 0.7 : 1 })}
      >
        <View style={{ marginTop: 1 }}>
          <Check on={accepted} />
        </View>
        <T step="sm" tone="text2" style={{ flex: 1, lineHeight: 19 }}>
          <Trans
            i18nKey={selfHosted ? "auth.termsCheckboxSelfHosted" : "auth.termsCheckboxWelcome"}
            components={{
              1: (
                <T
                  step="sm"
                  tone="accent"
                  style={{ textDecorationLine: "underline" }}
                  onPress={(e: any) => {
                    e.stopPropagation()
                    Linking.openURL(selfHosted ? LICENSE_URL : "https://teros.ai/terms")
                  }}
                />
              ),
            }}
          />
        </T>
      </Pressable>
    </View>
  )
}
