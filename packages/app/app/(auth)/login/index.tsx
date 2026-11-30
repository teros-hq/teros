import { useRouter } from "expo-router"
import React, { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { useAuthStore } from "../../../src/store/authStore"
import { getTerosClient } from "../../../src/services/terosClientSingleton"
import { useColors } from "../../../src/components/mca/primitives/useColors"
import { Btn, T } from "../../../src/components/ui/ds"
import {
  AuthBrand,
  AuthHelp,
  AuthShell,
  AuthSwitch,
  AuthTitle,
} from "../../../src/components/auth/AuthShell"
import { useSocialAuth } from "../../../src/components/auth/useSocialAuth"
import { SocialSignIn } from "../../../src/components/auth/SocialSignIn"
import { useSignInMethods } from "../../../src/components/auth/useSignInMethods"
import { useDevAutologin } from "../../../src/components/auth/useDevAutologin"
import { wsUrl } from "../../../src/config/runtime"
import { usePublicEdition } from "../../../src/config/edition"
import { CloudLoginHelp } from "../../../src/cloud/AuthExtras"

export default function Login() {
  const [checkingAuth, setCheckingAuth] = useState(true)

  const router = useRouter()
  const client = getTerosClient()
  const { isAuthenticated } = useAuthStore()
  const { t } = useTranslation()
  const c = useColors()
  const cloudEdition = usePublicEdition() === "cloud"

  // If already authenticated, go straight to workspace
  useEffect(() => {
    if (isAuthenticated) {
      router.replace("/")
    } else {
      setCheckingAuth(false)
    }
  }, [isAuthenticated])

  // Ensure WebSocket is connected
  useEffect(() => {
    if (checkingAuth) return
    if (!client.isConnectedOrConnecting()) {
      const serverUrl = wsUrl()
      if (serverUrl) client.connect(serverUrl)
    }
  }, [client, checkingAuth])

  const social = useSocialAuth()
  const signInMethods = useSignInMethods()
  // Local dev backend with TEROS_DEV_AUTOLOGIN=1: straight in, no form. Inert in prod.
  const devAutologin = useDevAutologin(!checkingAuth)

  if (checkingAuth || devAutologin !== "off") {
    return <View style={{ flex: 1, backgroundColor: c.bgFrame }} />
  }

  return (
    <AuthShell footer testID="login-card">
      <AuthBrand />
      <AuthTitle
        title={t("auth.signInTitle", { defaultValue: "Sign in to Teros" })}
        lead={t("auth.signInLead", {
          defaultValue: "Your team of agents picks up where you left off.",
        })}
      />

      {/* Providers the backend offers, then the divider; nothing when it offers none (SIGNM) */}
      <SocialSignIn
        methods={signInMethods}
        onPress={social}
        testIDPrefix="login"
        marginTop={24}
        emptyGap={24}
      />

      {/* Email path — the visible strings are pinned by the smoke tests */}
      <Btn
        variant="primary"
        size="lg"
        full
        icon="envelope-simple"
        onPress={() => router.push("/(auth)/login/email")}
        testID="login-email"
      >
        {t("auth.signInWithEmail")}
      </Btn>

      <AuthHelp>
        {(cloudEdition && CloudLoginHelp({ t })) || (
          <T step="12" tone="text2" testID="login-help-line">
            {t("auth.helpLineSelfHosted", {
              defaultValue: "Can't get in? Ask the person who runs this Teros to restore your access.",
            })}
          </T>
        )}
      </AuthHelp>

      <AuthSwitch
        question={t("auth.dontHaveAccount")}
        action={t("auth.signUp")}
        onPress={() => router.push("/(auth)/login/signup")}
        testID="login-signup-link"
      />
    </AuthShell>
  )
}
