/**
 * The app one or more agents need, the same card wherever it is asked
 * (PREQ-REQ-6). One press installs it and goes on to connect it, or gives
 * access. What it says is always what the server knows: nothing is done until
 * the agents can use the app. The look is the approved mock-up.
 */
import type { AppKeyField, AppRequestCard as Request } from "@teros/shared"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import type { AppRequestRef } from "../../services/AppRequestApi"
import { getTerosClient } from "../../services/terosClientSingleton"
import { openOrigin } from "../decisions/openOrigin"
import { AppSpinner } from "../ui/AppSpinner"
import { Btn, Card, Field, FieldLabel, OptionRow, T } from "../ui/ds"
import { AskHead, AskSheet } from "../waiting/AskCard"
import { TellAgent, wordsOf } from "../waiting/TellAgent"
import { appQuestion, namesOf, shortName } from "../waiting/waitingText"
import { AppIcon } from "./AppIcon"
import { useAppRequest } from "./useAppRequest"

type Place = "conversation" | "task" | "window"
/** What the person is doing with it now. */
type Doing = "nothing" | "installing" | "signing-in" | "key" | "connecting" | "telling"

/** How it ended, for who lists it. */
export interface RequestEnd {
  title: string
  text: string
  denied: boolean
}

const namesIn = (r: Request) => namesOf(r.askers.map((a) => shortName(a.agent.name)))

const originOf = (r: Request, i: number, place: Place) => {
  const { origin } = r.askers[i]
  // Its own origin needs no link there.
  if (!origin || origin.kind === place) return null
  const at = origin.kind === "task" ? origin : { ...origin, messageId: null }
  return { kind: origin.kind, open: () => void openOrigin(r.workspaceId, at) }
}

function useQuestion(r: Request | null): string {
  const { t } = useTranslation()
  if (!r) return ""
  return appQuestion(
    { ...r.asked, app: r.app.name, agents: r.askers.map((a) => a.agent.name) },
    t,
  )
}

/** Why each one needs it. With several, each reason has its name and its link. */
function Reasons({ r, place }: { r: Request; place: Place }) {
  const { t } = useTranslation()
  if (r.askers.length === 1) {
    const { reason } = r.askers[0]
    return reason ? (
      <T step="base" tone="text2">
        {reason}
      </T>
    ) : null
  }
  return (
    <View style={{ gap: 12 }}>
      {r.askers.map(({ agent, reason }, i) => {
        const origin = originOf(r, i, place)
        const name = origin ? t(`decisions.origin.${origin.kind}`) : ""
        return (
          <View key={`${agent.agentId}-${i}`} testID="request-reason">
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 24 }}>
              <T step="sm" style={{ flex: 1, minWidth: 0 }}>
                {shortName(agent.name)}
              </T>
              {origin ? (
                <Btn
                  variant="ghost"
                  size="sm"
                  iconRight="arrow-up-right"
                  accessibilityLabel={t("decisions.origin.open", { name })}
                  onPress={origin.open}
                  style={{ marginRight: -8, marginVertical: -6 }}
                >
                  {name}
                </Btn>
              ) : null}
            </View>
            {reason ? (
              <T step="base" tone="text2">
                {reason}
              </T>
            ) : null}
          </View>
        )
      })}
    </View>
  )
}

function Buttons({ children }: { children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
      {children}
    </View>
  )
}

function Working({ children }: { children: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 40 }}>
      <AppSpinner size="sm" />
      <T step="base" style={{ flex: 1, minWidth: 0 }}>
        {children}
      </T>
    </View>
  )
}

/** The key of the app. It goes from here to Teros and nowhere else. @spec PREQ-REQ-7 */
function KeyForm({
  r,
  fields,
  onSave,
  notNow,
}: {
  r: Request
  fields: AppKeyField[]
  onSave: (values: Record<string, string>) => void
  notNow: ReactNode
}) {
  const { t } = useTranslation()
  const [values, setValues] = useState<Record<string, string>>({})
  const filled = Object.fromEntries(
    Object.entries(values).flatMap(([k, v]) => (v.trim() ? [[k, v.trim()]] : [])),
  )
  const ready = fields.every((f) => !f.required || filled[f.name])
  const save = () => ready && onSave(filled)
  return (
    <View style={{ gap: 12 }}>
      {fields.map((f, i) => {
        const label =
          fields.length === 1 ? t("requests.key.label", { app: r.app.name }) : f.label
        return (
          <View key={f.name}>
            <FieldLabel>{label}</FieldLabel>
            <Field
              lg
              testID={`request-key-${f.name}`}
              accessibilityLabel={label}
              placeholder={f.hint ?? t("requests.key.paste")}
              secureTextEntry
              autoComplete="off"
              autoCorrect={false}
              autoCapitalize="none"
              autoFocus={i === 0}
              value={values[f.name] ?? ""}
              onChangeText={(v) => setValues((now) => ({ ...now, [f.name]: v }))}
              onSubmitEditing={save}
            />
          </View>
        )
      })}
      <T step="sm" tone="text2">
        {t("requests.key.safe", { names: namesIn(r), count: r.askers.length })}
      </T>
      <Buttons>
        <Btn variant="primary" testID="request-connect" disabled={!ready} onPress={save}>
          {t("requests.connect")}
        </Btn>
        {notNow}
      </Buttons>
    </View>
  )
}

/** The bottom of the card while it waits: one thing at a time. */
function Act({
  r,
  onChange,
  reload,
}: {
  r: Request
  onChange: (r: Request) => void
  reload: () => Promise<void>
}) {
  const { t } = useTranslation()
  const [doing, setDoing] = useState<Doing>("nothing")
  const [error, setError] = useState<string | null>(null)
  const [account, setAccount] = useState<string | null>(null)
  const ref = { workspaceId: r.workspaceId, requestId: r.requestId }
  const app = r.app.name
  const { step } = r
  const client = getTerosClient()

  // What is missing has changed, here or elsewhere: what was being done is over.
  const missing = JSON.stringify([step?.kind, step?.kind === "connect" && step.appId])
  const before = useRef(missing)
  useEffect(() => {
    if (before.current === missing) return
    before.current = missing
    setDoing((now) => (now === "connecting" ? "nothing" : now))
  }, [missing])

  const fail = (e: unknown) => {
    const { code, message } = e as { code?: string; message?: string }
    console.error("[requests] could not go on", r.requestId, e)
    setDoing("nothing")
    if (code === "INSTALL_FAILED") setError(t("requests.error.install", { app, why: message }))
    else if (code === "NO_WRITE_ACCESS")
      setError(t("requests.error.noWrite", { company: r.workspaceName }))
    else setError(t("decisions.failed"))
    // It may have been answered somewhere else.
    void reload()
  }

  const signIn = async (appId: string, opened: Window | null) => {
    setDoing("signing-in")
    try {
      await client.connectAppOAuth(appId, undefined, opened)
      setDoing("connecting")
    } catch (e) {
      // Closed or failed: the card says what is missing. @spec PREQ-REQ-8
      console.warn("[requests] the sign-in did not finish", appId, e)
      if (!opened) setError(t("requests.error.blocked"))
      setDoing("nothing")
    }
    await reload()
  }

  /** @spec PREQ-REQ-7 */
  const press = async () => {
    if (!step) return
    setError(null)
    const inWindow = step.kind === "install" ? step.inWindow : step.kind === "connect" && !step.keys
    // Opened on the press itself, or the browser blocks it.
    const opened = inWindow ? client.openAuthWindow() : null
    if (step.kind === "connect") setDoing(step.keys ? "key" : "signing-in")
    else setDoing(step.kind === "install" ? "installing" : "connecting")
    try {
      const { request } = await client.appRequest.press(ref, account ?? undefined)
      onChange(request)
      if (request.step?.kind !== "connect") {
        opened?.close()
        setDoing("nothing")
      } else if (request.step.keys) setDoing("key")
      else await signIn(request.step.appId, opened)
    } catch (e) {
      opened?.close()
      fail(e)
    }
  }

  const saveKey = async (appId: string, values: Record<string, string>) => {
    setDoing("connecting")
    setError(null)
    try {
      await client.app.configureCredentials(appId, values)
      await reload()
    } catch (e) {
      fail(e)
    }
  }

  const refuse = async () => {
    try {
      onChange((await client.appRequest.refuse(ref)).request)
    } catch (e) {
      fail(e)
    }
  }

  const notNow = (
    <Btn variant="sec" testID="request-not-now" onPress={() => void refuse()}>
      {t("requests.notNow")}
    </Btn>
  )

  const body = () => {
    if (!r.canAnswer || !step) {
      return (
        <T step="base" tone="text2">
          {t("requests.waits")}
        </T>
      )
    }
    switch (doing) {
      case "installing":
        return <Working>{t("requests.installing", { app })}</Working>
      case "signing-in":
        return (
          <T step="base">
            {t("requests.inWindow", { via: (step.kind === "connect" && step.via) || app })}
          </T>
        )
      case "connecting":
        return <Working>{t("requests.connecting", { app })}</Working>
      case "telling":
        return (
          <TellAgent
            draftKey={`request:${r.requestId}`}
            placeholder={t("decisions.tell", { name: namesIn(r) })}
            onBack={() => setDoing("nothing")}
            onSend={async (...said) => {
              try {
                onChange((await client.appRequest.say(ref, await wordsOf(said))).request)
                return { success: true }
              } catch (e) {
                console.error("[requests] could not say it", r.requestId, e)
                setError(t("decisions.failed"))
                return { success: false }
              }
            }}
          />
        )
      case "key":
        if (step.kind === "connect" && step.keys) {
          const { appId, keys } = step
          return (
            <KeyForm
              r={r}
              fields={keys}
              notNow={notNow}
              onSave={(values) => void saveKey(appId, values)}
            />
          )
        }
    }
    const accounts = step.kind === "access" && step.accounts.length > 1 ? step.accounts : []
    const label =
      step.kind === "access"
        ? "access"
        : step.kind === "connect"
          ? "connect"
          : step.connects
            ? "installAndConnect"
            : "install"
    return (
      <View style={{ gap: 14 }}>
        {r.halfDone ? <T step="base">
            {t(step.kind === "connect" && step.keys ? "requests.halfDoneKey" : "requests.halfDone", {
              app,
            })}
          </T> : null}
        {accounts.length ? (
          <View accessibilityLabel={t("requests.which")} style={{ gap: 2 }}>
            <T step="sm" tone="text2">
              {t("requests.which")}
            </T>
            {accounts.map((a) => (
              <OptionRow
                key={a.appId}
                testID={`request-account-${a.appId}`}
                on={account === a.appId}
                title={a.name}
                onPress={() => setAccount(a.appId)}
              />
            ))}
          </View>
        ) : null}
        {r.sharesAccount ? (
          <T step="sm" tone="text2">
            {t("requests.shares", { company: r.workspaceName })}
          </T>
        ) : null}
        <Buttons>
          <Btn
            variant="primary"
            testID="request-go"
            disabled={accounts.length > 0 && !account}
            onPress={() => void press()}
          >
            {t(`requests.${label}`)}
          </Btn>
          {notNow}
          {r.halfDone ? null : (
            <Btn
              variant="ghost"
              testID="request-something-else"
              onPress={() => setDoing("telling")}
            >
              {t("decisions.somethingElse")}
            </Btn>
          )}
        </Buttons>
      </View>
    )
  }
  return (
    <View accessibilityLiveRegion="polite" style={{ gap: 14 }}>
      {body()}
      {error ? (
        <T step="sm" tone="danger" accessibilityRole="alert">
          {error}
        </T>
      ) : null}
    </View>
  )
}

/** How it ended, said as something that has already happened. @spec PREQ-REQ-9 */
function useEnd(r: Request | null): RequestEnd | null {
  const { t } = useTranslation()
  const question = useQuestion(r)
  if (!r || r.status === "open") return null
  if (r.status === "closed") return { title: question, text: t("waiting.gone"), denied: true }
  const words = { names: namesIn(r), app: r.app.name, count: r.askers.length }
  return {
    title: t(`requests.${r.status}.title`, words),
    text: t(`requests.${r.status}.text`, words),
    denied: r.status === "refused",
  }
}

function Ended({ r, end, place }: { r: Request; end: RequestEnd; place: Place }) {
  const { t } = useTranslation()
  const [more, setMore] = useState(false)
  const question = useQuestion(r)
  return (
    <>
      {r.said ? (
        <View style={{ gap: 2 }}>
          {r.mine ? (
            <T step="sm" tone="text2">
              {t("decisions.you")}
            </T>
          ) : null}
          <T step="base">{r.said}</T>
        </View>
      ) : null}
      <T step="base" tone="text2" accessibilityLiveRegion="polite">
        {end.text}
      </T>
      {more ? (
        <View testID="request-context" style={{ gap: 8 }}>
          <T step="sm" tone="text2">
            {question}
          </T>
          <Reasons r={r} place={place} />
        </View>
      ) : null}
      <Btn
        testID="request-more"
        variant="ghost"
        size="sm"
        aria-expanded={more}
        onPress={() => setMore(!more)}
        style={{ alignSelf: "flex-start", marginLeft: -12, marginVertical: -8 }}
      >
        {t(more ? "decisions.lessInfo" : "decisions.moreInfo")}
      </Btn>
    </>
  )
}

/** @spec PREQ-REQ-6 */
export function AppRequestCard({
  workspaceId,
  requestId,
  place,
  onEnd,
}: AppRequestRef & {
  place: Place
  /** It has ended while it was on screen. */
  onEnd?: (end: RequestEnd) => void
}) {
  const { t } = useTranslation()
  const { request: r, setRequest, failed, reload } = useAppRequest({ workspaceId, requestId })
  const question = useQuestion(r)
  const end = useEnd(r)

  const wasOpen = useRef(false)
  useEffect(() => {
    if (!r) return
    if (end && wasOpen.current) onEnd?.(end)
    wasOpen.current = r.status === "open"
  })

  if (!r) {
    return (
      <Card pad={20} style={{ minHeight: 120, width: "100%", maxWidth: 600 }}>
        {failed ? (
          <View style={{ gap: 8, alignItems: "flex-start" }}>
            <T step="base" tone="text2">
              {t("requests.loadFailed")}
            </T>
            <Btn variant="sec" onPress={() => void reload()}>
              {t("decisions.retry")}
            </Btn>
          </View>
        ) : null}
      </Card>
    )
  }
  return (
    <AskSheet testID="request-card" quiet={!!end}>
      <AskHead
        company={r.workspaceName}
        askers={r.askers.map((a) => ({ ...a.agent, isAgent: true }))}
        origin={r.askers.length === 1 ? originOf(r, 0, place) : null}
      />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        <AppIcon mcaId={r.app.mcaId} />
        <T step="xl" accessibilityRole="header" style={{ flex: 1, minWidth: 0 }}>
          {end?.title ?? question}
        </T>
      </View>
      {end ? (
        <Ended r={r} end={end} place={place} />
      ) : (
        <>
          <Reasons r={r} place={place} />
          <Act r={r} onChange={setRequest} reload={reload} />
        </>
      )}
    </AskSheet>
  )
}
