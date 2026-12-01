import { formatSize, type MemoryActivateResult } from "@teros/shared"
import type { TFunction } from "i18next"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Linking, Platform, View } from "react-native"
import { copyToClipboard } from "../../../../lib/clipboard"
import { useTilingStore } from "../../../../store/tilingStore"
import { Badge, Btn, Card, Field, FieldHelp, FieldLabel, Note, OptionRow, Ph, ProgressRow, Tile, T } from "../../../../components/ui/ds"
import { useColors } from "../../../../components/mca/primitives/useColors"
import type { Controller } from "./useMemoryController"

export function openLink(url: string) {
  if (Platform.OS === "web") (globalThis as any).window?.open?.(url, "_blank", "noopener")
  else void Linking.openURL(url)
}

type Failure = Extract<MemoryActivateResult, { ok: false }>

export function PointRow({ tone, text }: { tone: "ok" | "warn"; text: string }) {
  const c = useColors()
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
      <Ph name={tone === "ok" ? "check" : "warning"} size={16} color={tone === "ok" ? c.tint.g.tx : c.tint.a.tx} style={{ marginTop: 1 }} />
      <T step="sm" tone="text2" style={{ flex: 1 }}>
        {text}
      </T>
    </View>
  )
}

export function Choose({ onLocal, onOnline }: { onLocal: () => void; onOnline: () => void }) {
  const { t } = useTranslation()
  const option = (kind: "local" | "online", icon: string, tag: string, tone: "g" | "i", onPress: () => void) => (
    <Card pad={20} hov onPress={onPress} testID={`memory-choose-${kind}`} style={{ flex: 1, minWidth: 280, gap: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Tile icon={icon} size="sm" />
        <Badge tone={tone} sm>
          {tag}
        </Badge>
      </View>
      <View style={{ gap: 4 }}>
        <T step="hsm">{t(`setup.memory.${kind}Title`)}</T>
        <T step="sm" tone="text2">
          {t(`setup.memory.${kind}Sub`)}
        </T>
      </View>
      <View style={{ gap: 8, flex: 1 }}>
        <PointRow tone="ok" text={t(`setup.memory.${kind}Pro1`)} />
        <PointRow tone="ok" text={t(`setup.memory.${kind}Pro2`)} />
        <PointRow tone="warn" text={t(`setup.memory.${kind}Con1`)} />
        <PointRow tone="warn" text={t(`setup.memory.${kind}Con2`)} />
      </View>
      <Btn size="md" variant="primary" onPress={onPress}>
        {t("setup.memory.chooseBtn")}
      </Btn>
    </Card>
  )
  return (
    <View style={{ gap: 20 }}>
      <Note tone="info" icon="info">
        <T step="12" style={{ fontWeight: "400" }}>
          {t("setup.memory.howTitle")}
        </T>
        {"\n"}
        {t("setup.memory.howBody")}
      </Note>
      <T step="lg">{t("setup.memory.chooseTitle")}</T>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {option("local", "desktop", t("setup.memory.privateTag"), "g", onLocal)}
        {option("online", "cloud", t("setup.memory.simpleTag"), "i", onOnline)}
      </View>
      <Card pad={20} style={{ gap: 10 }}>
        <T step="base">{t("setup.memory.helpTitle")}</T>
        <T step="sm" tone="text2">
          {t("setup.memory.helpPrivacy")} → <T step="sm" tone="accent">{t("setup.memory.helpPrivacyPick")}</T>
        </T>
        <T step="sm" tone="text2">
          {t("setup.memory.helpEasy")} → <T step="sm" tone="accent">{t("setup.memory.helpEasyPick")}</T>
        </T>
        <T step="12" tone="text3">
          {t("setup.memory.helpChange")}
        </T>
      </Card>
    </View>
  )
}

export function Step({
  n,
  done,
  warn,
  dim,
  title,
  children,
}: {
  n: number
  done?: boolean
  warn?: boolean
  dim?: boolean
  title: string
  children?: React.ReactNode
}) {
  return (
    <Card pad={20} style={{ opacity: dim ? 0.7 : 1 }}>
      <View style={{ flexDirection: "row", gap: 14, alignItems: "flex-start" }}>
        <Tile size="xs" tone={done ? "mint" : warn ? "amber" : dim ? "muted" : "accent"} icon={done ? "check" : warn ? "warning" : undefined}>
          {done || warn ? undefined : <T step="12">{String(n)}</T>}
        </Tile>
        <View style={{ flex: 1, gap: 10, minWidth: 0 }}>
          <T step="lg">{title}</T>
          {children}
        </View>
      </View>
    </Card>
  )
}

function Status({ tone, text }: { tone: "g" | "a" | "r"; text: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Badge tone={tone} dot sm>
        {text}
      </Badge>
    </View>
  )
}

export function CommandBox({ id, text }: { id: string; text: string }) {
  const { t } = useTranslation()
  const c = useColors()
  const [copied, setCopied] = useState(false)
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: c.field, borderRadius: 8, paddingLeft: 12, paddingRight: 4, minHeight: 36, flexWrap: "wrap" }}>
      <T step="code" style={{ flex: 1, minWidth: 160 }} selectable>
        {text}
      </T>
      <Btn
        size="sm"
        variant="ghost"
        icon={copied ? "check" : "copy"}
        testID={`memory-copy-${id}`}
        onPress={() => {
          void copyToClipboard(text).then((ok) => {
            setCopied(ok)
            setTimeout(() => setCopied(false), 2000)
          })
        }}
      >
        {copied ? t("common.copied") : t("setup.memory.s2Copy")}
      </Btn>
    </View>
  )
}

export function LocalSteps({ ctl, ollamaUrl, qdrantUrl, model }: { ctl: Controller; ollamaUrl: string; qdrantUrl: string; model: string }) {
  const { t } = useTranslation()
  const state = ctl.state!
  const ollama = state.ollama
  const ready = ollama.state === "ready"
  const pull = state.pull
  const pulling = pull?.state === "running"
  const modelReady = ready && ollama.hasModel
  const recheck = (
    <Btn size="md" variant="sec" icon="arrow-clockwise" loading={ctl.busy === "check"} testID="memory-recheck" onPress={() => void ctl.recheck(ollamaUrl)}>
      {t("setup.memory.s1Recheck")}
    </Btn>
  )
  return (
    <View style={{ gap: 12 }}>
      {ollama.state === "unreachable" ? (
        <Step n={1} warn title={t("setup.memory.downTitle")}>
          <Note tone="amber" icon="warning">
            {t("setup.memory.downBody")}
          </Note>
          <View style={{ gap: 10 }}>
            <View style={{ gap: 2 }}>
              <T step="base">{t("setup.memory.downTip1t")}</T>
              <T step="sm" tone="text2">
                {t("setup.memory.downTip1b")}
              </T>
            </View>
            <View style={{ gap: 6 }}>
              <T step="base">{t("setup.memory.downTip2t")}</T>
              <T step="sm" tone="text2">
                {t("setup.memory.downTip2b")}
              </T>
              <CommandBox id="serve" text={t("setup.memory.downCmd")} />
            </View>
            <View style={{ gap: 2 }}>
              <T step="base">{t("setup.memory.downTip3t")}</T>
              <T step="sm" tone="text2">
                {t("setup.memory.downTip3b")}
              </T>
            </View>
          </View>
          <View style={{ flexDirection: "row" }}>
            <Btn size="md" variant="primary" icon="arrow-clockwise" loading={ctl.busy === "check"} testID="memory-recheck" onPress={() => void ctl.recheck(ollamaUrl)}>
              {t("setup.memory.downRecheck")}
            </Btn>
          </View>
        </Step>
      ) : (
        <Step n={1} done={ready} title={t("setup.memory.s1Title")}>
          {ready ? (
            <Status tone="g" text={modelReady || pull?.state === "done" ? t("setup.memory.s1Ready") : t("setup.memory.s1Found")} />
          ) : (
            <>
              <Status tone="a" text={t("setup.memory.s1Missing")} />
              <T step="sm" tone="text2">
                {t("setup.memory.s1MissingBody")}
              </T>
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <Btn size="md" variant="primary" icon="download-simple" testID="memory-download-ollama" onPress={() => openLink("https://ollama.com/download")}>
                  {t("setup.memory.s1Download")}
                </Btn>
                {recheck}
              </View>
            </>
          )}
        </Step>
      )}

      <Step n={2} done={modelReady} dim={!ready} title={t("setup.memory.s2Title")}>
        {!ready ? (
          <T step="sm" tone="text2">
            {t("setup.memory.s2Waiting")}
          </T>
        ) : modelReady ? (
          <Status tone="g" text={t("setup.memory.s2Ready", { model })} />
        ) : (
          <>
            <T step="sm" tone="text2">
              {t("setup.memory.s2Body")}
            </T>
            <CommandBox id="pull" text={state.defaults.ollamaPullCommand} />
            {pulling ? (
              <View style={{ gap: 8 }}>
                <ProgressRow
                  testID="memory-pull-progress"
                  label={t("setup.memory.s2Pulling")}
                  state="running"
                  amount={pull!.totalBytes ? `${formatSize(pull!.completedBytes)} / ${formatSize(pull!.totalBytes)}` : undefined}
                  percent={pull!.totalBytes ? Math.round((pull!.completedBytes / pull!.totalBytes) * 100) : null}
                />
                <View style={{ flexDirection: "row" }}>
                  <Btn size="sm" variant="ghost" onPress={() => void ctl.cancelPull()}>
                    {t("setup.memory.s2Cancel")}
                  </Btn>
                </View>
              </View>
            ) : (
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <Btn size="md" variant="primary" icon="download-simple" testID="memory-pull" onPress={() => void ctl.pull(ollamaUrl)}>
                  {t("setup.memory.s2Pull")}
                </Btn>
                <Btn size="md" variant="sec" loading={ctl.busy === "check"} testID="memory-recheck-model" onPress={() => void ctl.recheck(ollamaUrl)}>
                  {t("setup.memory.s2Check")}
                </Btn>
              </View>
            )}
            {pull?.state === "failed" || ctl.pullError ? (
              <Note tone="red" icon="warning-circle">
                {t("setup.memory.s2Failed", { message: pull?.error ?? ctl.pullError })}
              </Note>
            ) : null}
          </>
        )}
      </Step>

      <Step n={3} dim={!modelReady} title={t("setup.memory.s3Title")}>
        <T step="sm" tone="text2">
          {modelReady ? t("setup.memory.s3BodyReady") : t("setup.memory.s3Waiting")}
        </T>
        {ctl.failure ? <FailureNote failure={ctl.failure} /> : null}
        {modelReady ? (
          <View style={{ flexDirection: "row" }}>
            <Btn
              size="lg"
              variant="primary"
              loading={ctl.busy === "activate"}
              testID="memory-activate"
              onPress={() => void ctl.activate({ service: "ollama", baseUrl: ollamaUrl, model, qdrantUrl })}
            >
              {ctl.busy === "activate" ? t("setup.memory.activating") : t("setup.memory.activate")}
            </Btn>
          </View>
        ) : null}
      </Step>
    </View>
  )
}

export function failureText(t: TFunction, failure: Failure): string {
  switch (failure.code) {
    case "rejected_key":
      return t("setup.memory.failRejected")
    case "model_missing":
      return t("setup.memory.failModel")
    case "qdrant":
      return t("setup.memory.failQdrant", { message: failure.message })
    case "unreachable":
      return t("setup.memory.failUnreachable")
    default:
      return t("setup.memory.failGeneric", { message: failure.message })
  }
}

export function FailureNote({ failure, actions }: { failure: Failure; actions?: React.ReactNode }) {
  const { t } = useTranslation()
  const c = useColors()
  return (
    <View style={{ gap: 12 }} testID="memory-failure">
      <Note tone="red" icon="x-circle">
        <T step="12" color={c.tint.r.tx}>
          {t("setup.memory.failTitle")}
        </T>
        {"\n"}
        {failureText(t, failure)}
      </Note>
      <T step="sm" tone="text2">
        {t("setup.memory.failKeep")}
      </T>
      {actions}
      {failure.detail ? (
        <View style={{ gap: 4 }}>
          <T step="12" tone="text3">
            {t("setup.memory.detail")}
          </T>
          <T step="code" tone="text2">
            {failure.detail}
          </T>
        </View>
      ) : null}
    </View>
  )
}

export function Advanced({
  lead,
  open,
  onToggle,
  children,
}: {
  lead: string
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  const { t } = useTranslation()
  return (
    <Card pad={20} style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <View style={{ flex: 1, minWidth: 220, gap: 2 }}>
          <T step="lg">{t("setup.memory.advTitle")}</T>
          <T step="12" tone="text2">
            {lead}
          </T>
        </View>
        <Btn size="sm" variant="sec" testID="memory-advanced-toggle" onPress={onToggle}>
          {open ? t("setup.memory.hide") : t("setup.memory.show")}
        </Btn>
      </View>
      {open ? <View style={{ gap: 14 }}>{children}</View> : null}
    </Card>
  )
}

export function LabeledField({
  label,
  help,
  value,
  onChange,
  placeholder,
  secret,
  testID,
}: {
  label: string
  help?: string
  value: string
  onChange: (v: string) => void
  placeholder?: string
  secret?: boolean
  testID?: string
}) {
  return (
    <View style={{ gap: 6 }}>
      <FieldLabel>{label}</FieldLabel>
      <Field mono value={value} onChangeText={onChange} placeholder={placeholder} secureTextEntry={secret} autoCapitalize="none" autoCorrect={false} testID={testID} />
      {help ? <FieldHelp>{help}</FieldHelp> : null}
    </View>
  )
}

export function LocalAdvanced({
  ollamaUrl,
  setOllamaUrl,
  model,
  setModel,
  qdrantUrl,
  setQdrantUrl,
  size,
}: {
  ollamaUrl: string
  setOllamaUrl: (v: string) => void
  model: string
  setModel: (v: string) => void
  qdrantUrl: string
  setQdrantUrl: (v: string) => void
  size: number
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <Advanced lead={t("setup.memory.advLocalLead")} open={open} onToggle={() => setOpen((o) => !o)}>
      <LabeledField label={t("setup.memory.fOllama")} help={t("setup.memory.fOllamaHelp")} value={ollamaUrl} onChange={setOllamaUrl} testID="memory-f-ollama" />
      <LabeledField label={t("setup.memory.fModel")} help={t("setup.memory.fModelHelp")} value={model} onChange={setModel} testID="memory-f-model" />
      <View style={{ gap: 6 }}>
        <FieldLabel>{t("setup.memory.fSize")}</FieldLabel>
        <T step="code" tone="text2">
          {t("setup.memory.fSizeAuto", { size })}
        </T>
      </View>
      <LabeledField label={t("setup.memory.fQdrant")} help={t("setup.memory.fQdrantHelp")} value={qdrantUrl} onChange={setQdrantUrl} testID="memory-f-qdrant" />
    </Advanced>
  )
}

export function OnlineSteps({ ctl, qdrantUrl }: { ctl: Controller; qdrantUrl: string }) {
  const { t } = useTranslation()
  const openWindow = useTilingStore((s) => s.openWindow)
  const state = ctl.state!
  const accounts = state.accounts
  const [account, setAccount] = useState<string>(accounts[0]?.id ?? "other")
  const [model, setModel] = useState(state.defaults.onlineModels.find((m) => m.recommended)?.id ?? state.defaults.onlineModels[0].id)
  const [addr, setAddr] = useState("")
  const [key, setKey] = useState("")
  const [otherModel, setOtherModel] = useState("")
  const firstAccount = accounts[0]?.id
  useEffect(() => {
    if (firstAccount) setAccount((cur) => (cur === "other" && !addr && !key && !otherModel ? firstAccount : cur))
  }, [firstAccount])
  const other = account === "other"
  const none = accounts.length === 0
  const canActivate = !other || (addr.trim() !== "" && otherModel.trim() !== "")
  const providers = () => openWindow("providers", {}, false)

  const run = () =>
    ctl.activate(
      other
        ? { service: "openai", baseUrl: addr.trim(), apiKey: key.trim(), model: otherModel.trim(), qdrantUrl }
        : { service: "openai", accountId: account, model, qdrantUrl },
    )

  const accountCard = (
    <Card pad={20} style={{ gap: 12 }}>
      <T step="lg">{t("setup.memory.a1Title")}</T>
      {none ? (
        <Note tone="info" icon="info">
          <T step="12">{t("setup.memory.noAccTitle")}</T>
          {"\n"}
          {t("setup.memory.noAccBody")}
        </Note>
      ) : null}
      <View style={{ gap: 4 }}>
        {accounts.map((a) => (
          <OptionRow
            key={a.id}
            on={account === a.id}
            testID={`memory-account-${a.id}`}
            title={t("setup.memory.aOpenai")}
            sub={t("setup.memory.aOpenaiBody")}
            right={
              <Badge tone="g" sm>
                {t("setup.memory.aConnected")}
              </Badge>
            }
            onPress={() => setAccount(a.id)}
          />
        ))}
        {none ? (
          <OptionRow on={false} testID="memory-connect-openai" title={t("setup.memory.aConnect")} sub={t("setup.memory.aConnectBody")} onPress={providers} right={<Ph name="arrow-square-out" size={16} />} />
        ) : null}
        <OptionRow on={other} testID="memory-account-other" title={t("setup.memory.aOther")} sub={t("setup.memory.aOtherBody")} onPress={() => setAccount("other")} />
      </View>
      {other ? (
        <View style={{ gap: 12 }}>
          <LabeledField label={t("setup.memory.oAddr")} help={t("setup.memory.oAddrHelp")} value={addr} onChange={setAddr} placeholder="https://ia.tuempresa.com/v1" testID="memory-o-addr" />
          <LabeledField label={`${t("setup.memory.oKey")} ${t("setup.memory.oKeyOpt")}`} value={key} onChange={setKey} secret placeholder="••••••••" testID="memory-o-key" />
          <LabeledField label={t("setup.memory.oModel")} help={t("setup.memory.oModelHelp")} value={otherModel} onChange={setOtherModel} placeholder={t("setup.memory.oModelPh")} testID="memory-o-model" />
        </View>
      ) : null}
    </Card>
  )

  const modelCard = other ? null : (
    <Card pad={20} style={{ gap: 12 }}>
      <T step="lg">{t("setup.memory.m2Title")}</T>
      <View style={{ gap: 4 }}>
        {state.defaults.onlineModels.map((m) => (
          <OptionRow
            key={m.id}
            on={model === m.id}
            testID={`memory-model-${m.id}`}
            title={m.recommended ? t("setup.memory.mStandard") : t("setup.memory.mPrecise")}
            sub={`${m.recommended ? t("setup.memory.mStandardBody") : t("setup.memory.mPreciseBody")}\n${m.id}`}
            right={
              m.recommended ? (
                <Badge tone="i" sm>
                  {t("setup.memory.mRecommended")}
                </Badge>
              ) : undefined
            }
            onPress={() => setModel(m.id)}
          />
        ))}
      </View>
    </Card>
  )

  const failure = ctl.failure
  const activateCard = (
    <Card pad={20} style={{ gap: 12 }}>
      <T step="lg">{t("setup.memory.a3Title")}</T>
      {failure ? (
        <FailureNote
          failure={failure}
          actions={
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <Btn size="md" variant="primary" icon="arrow-clockwise" loading={ctl.busy === "activate"} testID="memory-retry" disabled={!canActivate} onPress={() => void run()}>
                {t("setup.memory.retry")}
              </Btn>
              {!other ? (
                <Btn size="md" variant="sec" onPress={providers}>
                  {t("setup.memory.openProviders")}
                </Btn>
              ) : null}
            </View>
          }
        />
      ) : (
        <>
          <T step="sm" tone="text2">
            {t("setup.memory.a3Body")}
          </T>
          <View style={{ flexDirection: "row" }}>
            <Btn
              size="lg"
              variant="primary"
              loading={ctl.busy === "activate"}
              testID="memory-activate"
              disabled={!canActivate}
              onPress={() => void run()}
            >
              {ctl.busy === "activate" ? t("setup.memory.activating") : t("setup.memory.activate")}
            </Btn>
          </View>
          <Note tone="amber" icon="warning">
            <T step="12">{t("setup.memory.noticeTitle")}</T>
            {"\n"}
            {t("setup.memory.noticeBody")}
          </Note>
        </>
      )}
    </Card>
  )

  return (
    <View style={{ gap: 12 }}>
      {accountCard}
      {modelCard}
      {activateCard}
    </View>
  )
}

export function Active({ ctl, onChange }: { ctl: Controller; onChange: () => void }) {
  const { t } = useTranslation()
  const c = useColors()
  const state = ctl.state!
  const config = state.config
  const local = config?.service === "ollama"
  const row = (label: string, value: React.ReactNode) => (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", paddingVertical: 8 }}>
      <T step="sm" tone="text2">
        {label}
      </T>
      {value}
    </View>
  )
  const works = state.check?.ok !== false
  return (
    <View style={{ gap: 14 }}>
      <Note tone="green" icon="check-circle">
        <T step="12">{ctl.justActivated ? t("setup.memory.activated") : t("setup.memory.actBanner")}</T>
        {"\n"}
        {t("setup.memory.actBannerBody")}
      </Note>
      <Card pad={20} style={{ gap: 6 }}>
        <T step="xs" tone="text3">
          {t("setup.memory.actTitle")}
        </T>
        {row(
          t("setup.memory.actWhere"),
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Ph name={local ? "desktop" : "cloud"} size={16} color={c.text2} />
            <T step="sm">{local ? t("setup.memory.actWhereLocal") : t("setup.memory.actWhereOnline")}</T>
          </View>,
        )}
        {row(t("setup.memory.actModel"), <T step="code">{config?.model}</T>)}
        {row(
          t("setup.memory.actLast"),
          <Badge tone={works ? "g" : "r"} dot sm>
            {works ? t("setup.memory.actWorks") : (state.check?.message ?? "")}
          </Badge>,
        )}
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", paddingTop: 10 }}>
          <Btn size="md" variant="sec" testID="memory-change" onPress={onChange}>
            {t("setup.memory.actChange")}
          </Btn>
          <Btn size="md" variant="sec" loading={ctl.busy === "deactivate"} testID="memory-deactivate" onPress={() => void ctl.deactivate()}>
            {ctl.busy === "deactivate" ? t("setup.memory.actDeactivating") : t("setup.memory.actDeactivate")}
          </Btn>
        </View>
      </Card>
    </View>
  )
}
