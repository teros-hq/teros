import { isLocalServiceBusy, type Requirement, type SetupField, type SetupFieldOption, type SetupTestWarning } from "@teros/shared"
import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Linking, Platform, View } from "react-native"
import { Btn, Field, FieldHelp, FieldLabel, Note, OptionRow, T } from "../../components/ui/ds"
import { getTerosClient } from "../../services/terosClientSingleton"
import { useSetupStore } from "../../store/setupStore"
import { backendUrl } from "../../config/runtime"
import { requirementHelp, requirementReason } from "../../components/setup/requirementText"
import { LocalServicePanel } from "../../components/setup/LocalServicePanel"
import { CredentialInput } from "../../components/apps/CredentialInput"
import { copyToClipboard } from "../../lib/clipboard"

function openLink(url: string) {
  if (Platform.OS === "web") (globalThis as any).window?.open?.(url, "_blank", "noopener")
  else void Linking.openURL(url)
}

type Copy = ReturnType<typeof useCopy>

function useCopy() {
  const [copied, setCopied] = useState<{ id: string; ok: boolean } | null>(null)
  const run = async (id: string, text: string) => {
    const ok = await copyToClipboard(text)
    setCopied({ id, ok })
    if (ok) setTimeout(() => setCopied((c) => (c?.id === id ? null : c)), 2000)
  }
  return { run, ok: (id: string) => copied?.id === id && copied.ok, failed: (id: string) => copied?.id === id && !copied.ok }
}

function CopyBtn({ copy, id, text }: { copy: Copy; id: string; text: string }) {
  const { t } = useTranslation()
  const ok = copy.ok(id)
  return (
    <Btn size="sm" variant="ghost" icon={ok ? "check" : "copy"} testID={`setup-copy-${id}`} onPress={() => void copy.run(id, text)}>
      {ok ? t("common.copied") : t("setup.actions.copy")}
    </Btn>
  )
}

function CopyFailed({ copy, id }: { copy: Copy; id: string }) {
  const { t } = useTranslation()
  return copy.failed(id) ? <FieldHelp error>{t("setup.actions.copyFailed")}</FieldHelp> : null
}

type TestState =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "ok"; ms?: number; warning?: SetupTestWarning; message?: string }
  | { kind: "failed"; message: string }

function isShown(field: SetupField, values: Record<string, string>): boolean {
  if (!field.showWhen) return true
  return field.showWhen.values.includes((values[field.showWhen.key] ?? "").trim())
}

function initialValues(fields: SetupField[]): Record<string, string> {
  return Object.fromEntries(fields.map((f) => [f.key, f.secret ? "" : (f.value ?? "")]))
}

function callbackPath(itemId: string): string {
  return itemId.startsWith("signin.") ? `/auth/${itemId.slice(7)}/callback` : "/auth/mca/callback"
}

function withDefaults(values: Record<string, string>, itemId: string): Record<string, string> {
  if ("REDIRECT_URI" in values && !values.REDIRECT_URI) {
    const base = backendUrl() || (globalThis as any).location?.origin || ""
    return { ...values, REDIRECT_URI: `${base.replace(/\/$/, "")}${callbackPath(itemId)}` }
  }
  return values
}

function fieldLabel(t: (k: string, o?: any) => string, f: SetupField): string {
  return t(`setup.fields.${f.key}`, { defaultValue: f.label })
}

function SetupForm({ item, onSaved }: { item: Requirement; onSaved: () => void }) {
  const { t } = useTranslation()
  const setStatus = useSetupStore((s) => s.setStatus)
  const fields = item.fields ?? []
  const [values, setValues] = useState<Record<string, string>>(() => withDefaults(initialValues(fields), item.id))
  const [test, setTest] = useState<TestState>({ kind: "idle" })
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null)
  const [generation, setGeneration] = useState(0)
  const copy = useCopy()

  useEffect(() => {
    setValues(withDefaults(initialValues(item.fields ?? []), item.id))
  }, [item.id])

  const visible = useMemo(() => fields.filter((f) => isShown(f, values)), [fields, values])
  const missing = visible.some((f) => f.required && !(values[f.key] ?? "").trim() && !(f.secret && f.isSet))
  const sendable = () => Object.fromEntries(Object.entries(values).filter(([k]) => visible.some((f) => f.key === k)))
  const untestable = (item as Requirement & { untestable?: boolean }).untestable === true
  const ownKeyOptional = item.reason?.code === "app_own_key_optional"
  const emptyOptionalForm = ownKeyOptional && !visible.some((f) => (values[f.key] ?? "").trim() !== "")
  const canSave = !missing && !saving && (untestable || test.kind === "ok")

  const change = (key: string, value: string) => {
    setValues((v) => ({ ...v, [key]: value }))
    setTest({ kind: "idle" })
    setMessage(null)
  }

  const choose = (key: string, option: SetupFieldOption) => {
    const preset = Object.fromEntries(
      Object.entries(option.preset ?? {}).filter(([k]) => fields.some((f) => f.key === k && !f.secret)),
    )
    setValues((v) => ({ ...v, ...preset, [key]: option.value }))
    setTest({ kind: "idle" })
    setMessage(null)
  }

  const runTest = async () => {
    setTest({ kind: "running" })
    setMessage(null)
    try {
      const out = await getTerosClient().setup.test(item.id, sendable())
      setTest(
        out.ok ? { kind: "ok", ms: out.ms, warning: out.warning, message: out.message } : { kind: "failed", message: out.message },
      )
    } catch (err: any) {
      setTest({ kind: "failed", message: err?.message ?? String(err) })
    }
  }

  const save = async () => {
    setSaving(true)
    try {
      const status = await getTerosClient().setup.save(item.id, sendable())
      setStatus(status)
      setMessage({ tone: "ok", text: t("setup.form.saved") })
      setValues(initialValues(status.requirements.find((r) => r.id === item.id)?.fields ?? fields))
      setGeneration((g) => g + 1)
      setTest({ kind: "idle" })
      onSaved()
    } catch (err: any) {
      setMessage({ tone: "error", text: t("setup.form.saveFailed", { message: err?.message ?? String(err) }) })
    } finally {
      setSaving(false)
    }
  }

  const clear = async () => {
    setSaving(true)
    try {
      const status = await getTerosClient().setup.clear(item.id)
      setStatus(status)
      setValues(initialValues(status.requirements.find((r) => r.id === item.id)?.fields ?? fields))
      setGeneration((g) => g + 1)
      setMessage(null)
    } catch (err: any) {
      setMessage({ tone: "error", text: t("setup.form.saveFailed", { message: err?.message ?? String(err) }) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <View style={{ gap: 12 }} testID={`setup-form-${item.id}`}>
      <RowHelp item={item} />
      {visible.map((f) =>
        f.options ? (
          <View key={f.key}>
            <FieldLabel>{fieldLabel(t, f)}</FieldLabel>
            <View style={{ gap: 6 }}>
              {f.options.map((o) => (
                <OptionRow
                  key={o.value}
                  on={(values[f.key] || "") === o.value}
                  title={t(`setup.options.${o.value}`, { defaultValue: o.label })}
                  onPress={() => choose(f.key, o)}
                />
              ))}
              {f.options
                .filter((o) => o.command && (values[f.key] || "") === o.value)
                .map((o) => (
                  <View key={`${o.value}-command`}>
                    <FieldLabel
                      right={<CopyBtn copy={copy} id={o.value} text={o.command ?? ""} />}
                    >
                      {t(`setup.optionCommand.${o.value}`, { defaultValue: t("setup.form.runOnce") })}
                    </FieldLabel>
                    <Field testID={`setup-command-${o.value}`} value={o.command ?? ""} editable={false} mono />
                    <CopyFailed copy={copy} id={o.value} />
                    {t(`setup.optionHelp.${o.value}`, { defaultValue: "" }) ? (
                      <FieldHelp>{t(`setup.optionHelp.${o.value}`)}</FieldHelp>
                    ) : null}
                  </View>
                ))}
            </View>
          </View>
        ) : f.secret ? (
          <CredentialInput
            key={`${f.key}-${generation}`}
            testID={`setup-field-${f.key}`}
            style={{ marginBottom: 0 }}
            field={{
              name: f.key,
              label: fieldLabel(t, f),
              type: "password",
              required: f.required,
              placeholder: f.placeholder,
              isSet: f.isSet,
            }}
            onChange={(v) => change(f.key, v)}
          />
        ) : (
          <View key={f.key}>
            <FieldLabel
              required={f.required}
              right={
                f.key === "REDIRECT_URI" ? <CopyBtn copy={copy} id={f.key} text={values[f.key] ?? ""} /> : undefined
              }
            >
              {fieldLabel(t, f)}
            </FieldLabel>
            <Field
              testID={`setup-field-${f.key}`}
              value={values[f.key] ?? ""}
              onChangeText={(v) => change(f.key, v)}
              autoCapitalize="none"
              autoCorrect={false}
              mono
              placeholder={f.placeholder ?? ""}
            />
            <CopyFailed copy={copy} id={f.key} />
          </View>
        ),
      )}

      {"REDIRECT_URI" in values && !requirementHelp(t, item) ? (
        <T step="12" tone="text3">
          {t("setup.form.redirectHelp")}
        </T>
      ) : null}
      {item.usedBy?.length ? (
        <T step="12" tone="text2">
          {t("setup.usedBy", { apps: item.usedBy.join(", ") })}
        </T>
      ) : null}

      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        {!untestable ? (
          <Btn
            size="sm"
            variant="sec"
            icon="play"
            testID="setup-test"
            loading={test.kind === "running"}
            disabled={missing || test.kind === "running"}
            onPress={runTest}
          >
            {t("setup.actions.test")}
          </Btn>
        ) : null}
        <Btn size="sm" variant="primary" icon="check" testID="setup-save" loading={saving} disabled={!canSave} onPress={save}>
          {t("setup.actions.save")}
        </Btn>
        {item.source === "product" ? (
          <Btn size="sm" variant="ghost" testID="setup-clear" disabled={saving} onPress={clear}>
            {t("setup.actions.remove")}
          </Btn>
        ) : null}
      </View>

      {missing ? (
        emptyOptionalForm ? null : (
          <T step="12" tone="text3">
            {t("setup.form.required")}
          </T>
        )
      ) : untestable ? (
        <T step="12" tone="text3">
          {t(`setup.untestable.${item.id.split(".")[0]}`, { defaultValue: t("setup.form.untestable") })}
        </T>
      ) : test.kind === "idle" && !message ? (
        <T step="12" tone="text3">
          {t("setup.form.testFirst")}
        </T>
      ) : null}
      {test.kind === "ok" ? (
        <Note tone="green" icon="check-circle">
          {t(`setup.testOk.${item.id.replace(/\./g, "_")}`, {
            message: test.message ?? "",
            defaultValue: t("setup.form.testOk", { ms: test.ms ?? 0 }),
          })}
        </Note>
      ) : null}
      {test.kind === "ok" && test.warning ? (
        <Note tone="amber" icon="warning-circle">
          {t(`setup.warning.${test.warning.code}`, { ...(test.warning.params ?? {}), defaultValue: "" })}
        </Note>
      ) : null}
      {test.kind === "failed" ? (
        <Note tone="red" icon="warning-circle">
          {t("setup.form.testFailed", { message: test.message })}
        </Note>
      ) : null}
      {message ? (
        <Note tone={message.tone === "ok" ? "green" : "red"} icon={message.tone === "ok" ? "check-circle" : "warning-circle"}>
          {message.text}
        </Note>
      ) : null}
    </View>
  )
}

function RowHelp({ item }: { item: Requirement }) {
  const { t } = useTranslation()
  const help = requirementHelp(t, item)
  if (!help) return null
  return (
    <View style={{ gap: 6, alignItems: "flex-start" }}>
      <Note tone="neutral" icon="list-numbers" style={{ alignSelf: "stretch" }}>
        {help.steps}
      </Note>
      {help.url ? (
        <Btn size="sm" variant="ghost" icon="arrow-square-out" testID="setup-help-open" onPress={() => openLink(help.url!)}>
          {help.open ?? help.url}
        </Btn>
      ) : null}
    </View>
  )
}

function RunCommand({ item }: { item: Requirement }) {
  const { t } = useTranslation()
  const command = item.fix?.where ?? ""
  const reason = item.state === "ready" ? requirementReason(t, item) : null
  const copy = useCopy()
  return (
    <View testID={`setup-run-${item.id}`}>
      {reason ? (
        <T step="12" tone="text2" style={{ marginBottom: 8 }}>
          {reason}
        </T>
      ) : null}
      <FieldLabel right={<CopyBtn copy={copy} id={item.id} text={command} />}>{t("setup.form.runOnServer")}</FieldLabel>
      <Field testID={`setup-command-${item.id}`} value={command} editable={false} mono />
      <CopyFailed copy={copy} id={item.id} />
    </View>
  )
}

function WithLocalChoice({ item, onSaved }: { item: Requirement; onSaved: () => void }) {
  const { t } = useTranslation()
  const setStatus = useSetupStore((s) => s.setStatus)
  const local = item.local!
  const serviceId = local.offer.id
  const preferLocal =
    local.active || isLocalServiceBusy(local.status) || local.status.phase === "failed" || item.state !== "ready"
  const [choice, setChoice] = useState<"local" | "service">(preferLocal ? "local" : "service")
  return (
    <View style={{ gap: 12 }}>
      <View style={{ gap: 4 }}>
        <OptionRow
          testID={`setup-choice-local-${serviceId}`}
          on={choice === "local"}
          title={t(`setup.local.${serviceId}.choice`, { defaultValue: t("setup.local.generic.choice") })}
          onPress={() => setChoice("local")}
        />
        <OptionRow
          testID={`setup-choice-service-${serviceId}`}
          on={choice === "service"}
          title={t(`setup.local.${serviceId}.otherChoice`, { defaultValue: t("setup.local.generic.otherChoice") })}
          onPress={() => setChoice("service")}
        />
      </View>
      {choice === "local" ? (
        <LocalServicePanel
          rowId={item.id}
          view={local}
          onChanged={(status) => {
            if (status) setStatus(status)
            onSaved()
          }}
        />
      ) : (
        <SetupForm item={item} onSaved={onSaved} />
      )}
    </View>
  )
}

export function SetupRowBody({ item, onSaved }: { item: Requirement; onSaved: () => void }) {
  const { t } = useTranslation()
  const files = item.files?.join(", ")
  if (item.editable && item.local) return <WithLocalChoice item={item} onSaved={onSaved} />
  if (item.editable && item.fields?.length) return <SetupForm item={item} onSaved={onSaved} />
  if (item.fix?.kind === "run" && item.fix.where) return <RunCommand item={item} />
  return (
    <View style={{ gap: 8 }}>
      {item.state !== "ready" ? <RowHelp item={item} /> : null}
      {item.source === "file" ? (
        <Note tone="neutral" icon="file-lock">
          {t("setup.form.fileWins")}
          {files ? `\n${files}` : ""}
        </Note>
      ) : files && item.state !== "ready" ? (
        <Note tone="neutral" icon="file-text">
          {t("setup.setToday", { files })}
        </Note>
      ) : null}
      {item.state !== "ready" && item.who === "operator" && item.source !== "file" ? (
        <T step="12" tone="text3">
          {t("setup.noProductForm")}
        </T>
      ) : null}
    </View>
  )
}
