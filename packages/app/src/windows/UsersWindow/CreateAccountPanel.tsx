import { useState } from "react"
import { useTranslation } from "react-i18next"
import { useWindowDimensions, View } from "react-native"
import { Btn, Card, Field, FieldHelp, FieldLabel, IconBtn, Note, T } from "../../components/ui/ds"
import { MIN_PASSWORD_LENGTH, passwordRules } from "../../services/passwordRules"
import { getTerosClient } from "../../services/terosClientSingleton"
import { useSetupGuidance } from "../../store/setupStore"

export function CreateAccountPanel({ onCreated }: { onCreated: () => void }) {
  const { t } = useTranslation()
  const guidance = useSetupGuidance()
  const narrow = useWindowDimensions().width <= 620
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ tone: "green" | "red"; text: string } | null>(null)

  if (!guidance.isAdmin || !guidance.active) return null

  const rules = passwordRules(password, password)
  const ready = name.trim() !== "" && email.trim() !== "" && rules.minLength === "met" && !busy

  const create = async () => {
    setBusy(true)
    setResult(null)
    try {
      const account = await getTerosClient().setup.createAccount({ displayName: name, email, password })
      setResult({ tone: "green", text: t("setup.createAccount.created", { email: account.email }) })
      setName("")
      setEmail("")
      setPassword("")
      setOpen(false)
      onCreated()
    } catch (err: any) {
      setResult({ tone: "red", text: t("setup.createAccount.failed", { message: err?.message ?? String(err) }) })
    } finally {
      setBusy(false)
    }
  }

  const openButton = (
    <Btn size="sm" variant="sec" icon="user-plus" testID="users-create-account-open" onPress={() => setOpen(true)}>
      {t("setup.createAccount.open")}
    </Btn>
  )

  return (
    <View style={{ gap: 12, marginTop: 16, marginBottom: 16 }} testID="users-create-account">
      <Note tone="neutral" icon="envelope-simple-open" action={open || narrow ? undefined : openButton}>
        {t(guidance.missing("email") ? "setup.createAccount.why" : "setup.createAccount.whyEmail")}
      </Note>
      {!open && narrow ? <View style={{ flexDirection: "row" }}>{openButton}</View> : null}
      {open ? (
        <Card pad style={{ gap: 12 }}>
          <View>
            <FieldLabel required>{t("setup.createAccount.name")}</FieldLabel>
            <Field testID="create-account-name" value={name} onChangeText={setName} autoCorrect={false} />
          </View>
          <View>
            <FieldLabel required>{t("setup.createAccount.email")}</FieldLabel>
            <Field
              testID="create-account-email"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
            />
          </View>
          <View>
            <FieldLabel required>{t("setup.createAccount.password")}</FieldLabel>
            <Field
              testID="create-account-password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry={!showPassword}
              autoCapitalize="none"
              autoCorrect={false}
              error={rules.minLength === "failed"}
              right={
                <IconBtn
                  plain
                  sm
                  icon={showPassword ? "eye-slash" : "eye"}
                  testID="create-account-password-toggle"
                  onPress={() => setShowPassword(!showPassword)}
                  style={{ marginRight: -6 }}
                  title={
                    showPassword
                      ? t("auth.hidePassword", { defaultValue: "Hide password" })
                      : t("auth.showPassword", { defaultValue: "Show password" })
                  }
                />
              }
            />
            <FieldHelp error={rules.minLength === "failed"}>
              {t("setup.createAccount.passwordHelp", { min: MIN_PASSWORD_LENGTH })}
            </FieldHelp>
          </View>
          <T step="12" tone="text2" testID="create-account-models">
            {t("setup.createAccount.models")}
          </T>
          <View style={{ flexDirection: "row", gap: 10, alignItems: "center" }}>
            <Btn size="sm" variant="primary" icon="check" testID="create-account-submit" loading={busy} disabled={!ready} onPress={create}>
              {t("setup.createAccount.submit")}
            </Btn>
            <Btn size="sm" variant="ghost" disabled={busy} onPress={() => setOpen(false)}>
              {t("setup.createAccount.cancel")}
            </Btn>
          </View>
        </Card>
      ) : null}
      {result ? (
        <Note tone={result.tone} icon={result.tone === "green" ? "check-circle" : "warning-circle"}>
          {result.text}
        </Note>
      ) : null}
    </View>
  )
}
