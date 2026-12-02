import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Linking, Platform, View } from "react-native"
import { CredentialInput } from "../../../components/apps/CredentialInput"
import type { ReactNode } from "react"
import { Badge, Btn, Card, Field, FieldHelp, FieldLabel, LGroup, LRow, Note, OptionRow, Page, PageHead, T, Tile } from "../../../components/ui/ds"
import { getTerosClient } from "../../../services/terosClientSingleton"
import { useSetupStore } from "../../../store/setupStore"
import { AskIria } from "../askIria"
import { fieldValue, failureHint, readableFailure, initialMode, keyIsSet, mailBadge, RESEND_TEST_SENDER, type MailMode } from "./mail/mailState"
import type { SetupPageProps } from "./types"

type Phase = { kind: "idle" } | { kind: "sending" } | { kind: "sent"; to: string } | { kind: "failed"; message: string }

function StepCard({ step, title, lead, children }: { step: number; title: string; lead?: string; children?: ReactNode }) {
  return (
    <Card pad={20}>
      <View style={{ flexDirection: "row", gap: 16, alignItems: "flex-start" }}>
        <Tile xs>
          <T step="sm" tone="accent">
            {step}
          </T>
        </Tile>
        <View style={{ flex: 1, minWidth: 0, gap: 12 }}>
          <View style={{ gap: 4 }}>
            <T step="base">{title}</T>
            {lead ? (
              <T step="sm" tone="text2">
                {lead}
              </T>
            ) : null}
          </View>
          {children}
        </View>
      </View>
    </Card>
  )
}

function IconList({ title, items, icon, tone, testID }: { title: string; items: string[]; icon: string; tone: "amber" | "mint"; testID: string }) {
  return (
    <View testID={testID} style={{ flex: 1, minWidth: 240 }}>
      <LGroup style={{ flex: 1 }}>
        <LRow>
          <T step="base">{title}</T>
        </LRow>
        {items.map((text) => (
          <LRow key={text} gap={12} style={{ alignItems: "flex-start" }}>
            <Tile xs tone={tone} icon={icon} />
            <T step="sm" tone="text2" style={{ flex: 1 }}>
              {text}
            </T>
          </LRow>
        ))}
      </LGroup>
    </View>
  )
}

function openLink(url: string) {
  if (Platform.OS === "web") (globalThis as any).window?.open?.(url, "_blank", "noopener")
  else void Linking.openURL(url)
}

export default function MailPage({ onBack }: SetupPageProps) {
  const { t } = useTranslation()
  const status = useSetupStore((s) => s.status)
  const setStatus = useSetupStore((s) => s.setStatus)
  const refresh = useSetupStore((s) => s.refresh)
  const item = status?.requirements.find((r) => r.id === "email")
  const savedFrom = fieldValue(item, "fromEmail")

  const [mode, setMode] = useState<MailMode>(() => initialMode(savedFrom))
  const [apiKey, setApiKey] = useState("")
  const [fromEmail, setFromEmail] = useState(savedFrom)
  const [fromName, setFromName] = useState(fieldValue(item, "fromName") || "Teros")
  const [phase, setPhase] = useState<Phase>({ kind: "idle" })
  const [generation, setGeneration] = useState(0)

  useEffect(() => {
    void refresh()
  }, [refresh])

  const loaded = !!item
  useEffect(() => {
    if (!item) return
    setFromEmail(fieldValue(item, "fromEmail"))
    setFromName(fieldValue(item, "fromName") || "Teros")
    setMode(initialMode(fieldValue(item, "fromEmail")))
  }, [loaded])

  const badge = mailBadge(item)
  const hasKey = keyIsSet(item)
  const missingKey = !apiKey.trim() && !hasKey
  const missingFrom = !fromEmail.trim()
  const reason = missingKey ? t("setup.mail.need.key") : missingFrom ? t("setup.mail.need.from") : undefined
  const sending = phase.kind === "sending"

  const pickMode = (next: MailMode) => {
    setMode(next)
    setPhase({ kind: "idle" })
    if (next === "test") setFromEmail(RESEND_TEST_SENDER)
    else if (fromEmail === RESEND_TEST_SENDER) setFromEmail("")
  }

  const sendAndActivate = async () => {
    setPhase({ kind: "sending" })
    const values = { resendApiKey: apiKey, fromEmail, fromName }
    try {
      const out = await getTerosClient().setup.test("email", values)
      if (!out.ok) {
        setPhase({ kind: "failed", message: out.message })
        return
      }
      const next = await getTerosClient().setup.save("email", values)
      setStatus(next)
      setApiKey("")
      setGeneration((g) => g + 1)
      setPhase({ kind: "sent", to: out.message })
    } catch (err: any) {
      setPhase({ kind: "failed", message: err?.message ?? String(err) })
    }
  }

  const deactivate = async () => {
    try {
      setStatus(await getTerosClient().setup.clear("email"))
      setApiKey("")
      setGeneration((g) => g + 1)
      setPhase({ kind: "idle" })
    } catch (err: any) {
      setPhase({ kind: "failed", message: err?.message ?? String(err) })
    }
  }

  const modes: { id: MailMode; tag?: boolean }[] = [{ id: "domain", tag: true }, { id: "test" }]
  const sub = item?.detail && badge.key === "active" ? item.detail : undefined

  return (
    <Page narrow>
      <Btn size="sm" variant="ghost" icon="arrow-left" testID="setup-page-back" onPress={onBack} style={{ alignSelf: "flex-start", marginBottom: 12 }}>
        {t("setup.mail.back")}
      </Btn>
      <PageHead
        title={t("setup.mail.title")}
        lead={t("setup.mail.lead")}
        actions={
          <Badge tone={badge.tone} dot sm>
            {t(`setup.mail.state.${badge.key}`)}
          </Badge>
        }
      />

      <View style={{ gap: 16 }} testID="setup-mail-page">
        {sub ? (
          <T step="12" tone="text2" testID="setup-mail-detail">
            {sub}
          </T>
        ) : null}
        {badge.key === "broken" ? (
          <Note tone="red" icon="warning-circle" testID="setup-mail-broken">
            {t("setup.mail.brokenReason")}
          </Note>
        ) : null}

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "stretch" }}>
          <IconList
            title={t("setup.mail.without.title")}
            icon="warning"
            tone="amber"
            items={[t("setup.mail.without.a"), t("setup.mail.without.b"), t("setup.mail.without.c")]}
            testID="setup-mail-without"
          />
          <IconList
            title={t("setup.mail.with.title")}
            icon="check"
            tone="mint"
            items={[t("setup.mail.with.a"), t("setup.mail.with.b"), t("setup.mail.with.c")]}
            testID="setup-mail-with"
          />
        </View>

        <Note tone="info" icon="info">
          {t("setup.mail.resend")}
        </Note>

        <StepCard step={1} title={t("setup.mail.s1.title")} lead={t("setup.mail.s1.lead")}>
          <Btn size="sm" variant="sec" icon="arrow-square-out" testID="setup-mail-open-resend" onPress={() => openLink("https://resend.com")} style={{ alignSelf: "flex-start" }}>
            {t("setup.mail.s1.open")}
          </Btn>
        </StepCard>

        <StepCard step={2} title={t("setup.mail.s2.title")}>
          <View style={{ gap: 6 }}>
            {modes.map((m) => (
              <OptionRow
                key={m.id}
                testID={`setup-mail-mode-${m.id}`}
                on={mode === m.id}
                title={t(`setup.mail.mode.${m.id}.title`)}
                sub={t(`setup.mail.mode.${m.id}.desc`)}
                right={m.tag ? <Badge tone="i" sm>{t("setup.mail.mode.recommended")}</Badge> : undefined}
                onPress={() => pickMode(m.id)}
              />
            ))}
          </View>
          {mode === "domain" ? (
            <Note tone="neutral" icon="list-numbers" testID="setup-mail-domain-steps">
              {t("setup.mail.domainSteps")}
            </Note>
          ) : (
            <Note tone="amber" icon="warning" testID="setup-mail-test-warning">
              {t("setup.mail.testOnly")}
            </Note>
          )}
        </StepCard>

        <StepCard step={3} title={t("setup.mail.s3.title")} lead={t("setup.mail.s3.lead")} />

        <StepCard step={4} title={t("setup.mail.s4.title")}>
          <CredentialInput
            key={`key-${generation}`}
            testID="setup-field-resendApiKey"
            style={{ marginBottom: 0 }}
            field={{
              name: "resendApiKey",
              label: t("setup.mail.field.key"),
              type: "password",
              required: true,
              placeholder: "re_...",
              hint: t("setup.mail.field.keyHint"),
              isSet: hasKey,
            }}
            onChange={(v) => {
              setApiKey(v)
              setPhase({ kind: "idle" })
            }}
          />
          <View>
            <FieldLabel required>{t("setup.mail.field.from")}</FieldLabel>
            <Field
              testID="setup-field-fromEmail"
              value={fromEmail}
              editable={mode !== "test"}
              onChangeText={(v) => {
                setFromEmail(v)
                setPhase({ kind: "idle" })
              }}
              autoCapitalize="none"
              autoCorrect={false}
              mono
              placeholder="teros@yourcompany.com"
            />
            <FieldHelp>{t(mode === "test" ? "setup.mail.field.fromHintTest" : "setup.mail.field.fromHint")}</FieldHelp>
          </View>
          <View>
            <FieldLabel right={<T step="codenote" tone="text3">{t("setup.mail.field.optional")}</T>}>{t("setup.mail.field.name")}</FieldLabel>
            <Field testID="setup-field-fromName" value={fromName} onChangeText={setFromName} placeholder="Teros" />
            <FieldHelp>{t("setup.mail.field.nameHint")}</FieldHelp>
          </View>
        </StepCard>

        <StepCard step={5} title={t("setup.mail.s5.title")} lead={t("setup.mail.s5.lead")}>
          {phase.kind === "sent" ? (
            <Note tone="green" icon="check-circle" testID="setup-mail-sent">
              {t("setup.mail.sent", { to: phase.to })}
            </Note>
          ) : null}
          {phase.kind === "failed" ? (
            <Note tone="red" icon="warning-circle" testID="setup-mail-failed">
              {t(`setup.mail.failed.${failureHint(phase.message)}`, { message: readableFailure(phase.message) })}
            </Note>
          ) : null}
          <View style={{ flexDirection: "row", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <Btn
              variant="primary"
              icon="paper-plane-tilt"
              testID="setup-mail-send"
              loading={sending}
              disabled={sending}
              disabledReason={reason}
              onPress={sendAndActivate}
            >
              {t(badge.key === "active" ? "setup.mail.sendActive" : "setup.mail.send")}
            </Btn>
            {item?.source === "product" ? (
              <Btn size="sm" variant="ghost" testID="setup-mail-clear" disabled={sending} onPress={deactivate}>
                {t("setup.mail.deactivate")}
              </Btn>
            ) : null}
          </View>
        </StepCard>

        <AskIria
          topic="mail"
          questions={[
            { text: t("setup.mail.ask.explain"), kind: "explain" },
            { text: t("setup.mail.ask.guide"), kind: "guide" },
            { text: t("setup.mail.ask.act"), kind: "act" },
          ]}
        />
      </View>
    </Page>
  )
}
