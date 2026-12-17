/**
 * PendingInvitations — MUW-14 Fase 2: explicit invitation acceptance.
 *
 * Two presentations of one flow (Pablo, 2026-10-27): every invitation creates
 * a pending entry; the invitee accepts or declines in the app — only then does
 * the membership become active.
 *
 *   <PendingInvitationsScreen /> — full screen. Shown by the RootResolver when
 *   the app opens with ?invite_email=...&invite_token=... (the email CTA):
 *   "You've been invited to X" with Accept / Decline, plus a clear message
 *   when the token is invalid (revoked, declined, already accepted).
 *
 *   <PendingInvitationsBanner /> — full-width strip for authenticated users
 *   whose email has pending invitations that did NOT come from the URL
 *   (invited-with-account, or the signup happened after the invite).
 *   Accept / Decline on every row, kept live by `workspace.invitations_changed`
 *   (MUW-REQ-31, MUW-REQ-32).
 *
 * Identity model (backend): the wire carries ONLY the token; the backend
 * resolves the account's email server-side and matches it against the invited
 * email. A leaked token alone can never grant membership.
 *
 * After a successful accept, the backend broadcasts `workspace.created` to the
 * accepter so the Navbar workspace list live-refreshes (addWorkspace is
 * upsert-safe).
 */

import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { AppSpinner } from "../ui/AppSpinner"
import { EditorialScreen } from "../ui/EditorialScreen"
import { Btn, IconBtn, Ph, T, Tile } from "../ui/ds"
import { useColors } from "../mca/primitives/useColors"
import { getTerosClient } from "../../services/terosClientSingleton"
import type { PendingInvitation } from "../../services/WorkspaceApi"

// ----------------------------------------------------------------------------
// Shared accept/decline logic
// ----------------------------------------------------------------------------

type Decision = "accept" | "decline"

interface DecisionState {
  busy: boolean
  /** Set when the backend rejected the accept/decline (e.g. invalid token). */
  error: "not-found" | "mismatch" | "generic" | null
  /** Set after a successful decision — the invitation is resolved. */
  done: "accepted" | "declined" | null
}

const INITIAL_STATE: DecisionState = { busy: false, error: null, done: null }

/** Shared accept/decline call — token-only wire, identity resolved server-side. */
async function decide(token: string, action: Decision): Promise<DecisionState> {
  const client = getTerosClient()
  try {
    if (action === "accept") {
      await client.workspace.acceptInvitation({ inviteToken: token })
      return { busy: false, error: null, done: "accepted" }
    }
    await client.workspace.declineInvitation({ inviteToken: token })
    return { busy: false, error: null, done: "declined" }
  } catch (e: any) {
    const code = String(e?.code ?? e?.errorCode ?? e?.message ?? "")
    if (code.includes("INVITATION_NOT_FOUND")) {
      return { busy: false, error: "not-found", done: null }
    }
    if (code.includes("INVITATION_EMAIL_MISMATCH")) {
      return { busy: false, error: "mismatch", done: null }
    }
    return { busy: false, error: "generic", done: null }
  }
}

/** i18n key for a decision error — shared by both presentations. */
export function inviteErrorKey(error: NonNullable<DecisionState["error"]>): string {
  switch (error) {
    case "not-found":
      return "invitations.errorNotFound"
    case "mismatch":
      return "invitations.errorMismatch"
    default:
      return "invitations.errorGeneric"
  }
}

// ----------------------------------------------------------------------------
// Screen (email CTA: ?invite_email=...&invite_token=...)
// ----------------------------------------------------------------------------

export function PendingInvitationsScreen({
  inviteEmail,
  inviteToken,
  onDone,
}: {
  inviteEmail: string
  inviteToken: string
  /** Called after the invitation is resolved (accepted, declined, or invalid)
   *  — the caller continues the normal root resolution. */
  onDone: () => void
}) {
  const { t } = useTranslation()
  const c = useColors()
  const [state, setState] = useState<DecisionState>(INITIAL_STATE)

  const handle = useCallback(
    async (action: Decision) => {
      if (state.busy || state.done) return
      setState((s) => ({ ...s, busy: true, error: null }))
      const result = await decide(inviteToken, action)
      setState(result)
      // After a successful decision, continue into the app after a beat so
      // the confirmation is visible.
      if (result.done) {
        setTimeout(onDone, 900)
      }
    },
    [inviteToken, onDone, state.busy, state.done],
  )

  if (state.done) {
    return (
      <EditorialScreen
        title={t(state.done === "accepted" ? "invitations.acceptedTitle" : "invitations.declinedTitle")}
        description={t(
          state.done === "accepted"
            ? "invitations.acceptedDescription"
            : "invitations.declinedDescription",
        )}
        actionLabel={t("invitations.continue")}
        onAction={onDone}
      />
    )
  }

  if (state.error) {
    // Token invalid / revoked / already accepted / email mismatch — a clear
    // message, with a way into the app anyway.
    return (
      <EditorialScreen
        title={t("invitations.errorTitle")}
        description={t(inviteErrorKey(state.error))}
        actionLabel={t("invitations.continue")}
        onAction={onDone}
      />
    )
  }

  return (
    <View
      testID="pending-invitations-screen"
      style={{
        flex: 1,
        justifyContent: "center",
        alignItems: "center",
        backgroundColor: c.bgPage,
        padding: 24,
      }}
    >
      <View style={{ maxWidth: 440, width: "100%", gap: 10 }}>
        {/* An invitation is news, not a warning: the accent tile, as the prototype (Invites.jsx). */}
        <Tile icon="envelope-open" lg />
        <T step="xl">{t("invitations.screenTitle")}</T>
        <T step="sm" tone="text2" style={{ lineHeight: 19 }}>
          {t("invitations.screenDescription", { email: inviteEmail })}
        </T>
        <View style={{ flexDirection: "row", gap: 10, marginTop: 18 }}>
          <Btn
            testID="invite-accept-btn"
            variant="primary"
            size="lg"
            icon="check"
            disabled={state.busy}
            onPress={() => handle("accept")}
          >
            {t("invitations.accept")}
          </Btn>
          <Btn
            testID="invite-decline-btn"
            variant="sec"
            size="lg"
            disabled={state.busy}
            onPress={() => handle("decline")}
          >
            {t("invitations.decline")}
          </Btn>
        </View>
        {state.busy ? (
          <View style={{ marginTop: 14, alignItems: "center" }}>
            <AppSpinner size="sm" variant="default" />
          </View>
        ) : null}
      </View>
    </View>
  )
}

// ----------------------------------------------------------------------------
// Banner (authenticated user with pending invitations)
// ----------------------------------------------------------------------------

/**
 * Strip at the top of the workspace layout listing the session's pending
 * invitations, each with its own Accept and Decline (MUW-REQ-32).
 *
 * It reloads `workspace.list_invitations` on mount, on every
 * `workspace.invitations_changed` signal and on every re-authentication of the
 * socket (MUW-REQ-31): the signal is not replayed after a disconnect, so a
 * reconnection is the only way to catch one that was missed.
 *
 * @spec MUW-REQ-31, MUW-REQ-32
 */
export function PendingInvitationsBanner() {
  const { t } = useTranslation()
  const c = useColors()
  const [invitations, setInvitations] = useState<PendingInvitation[] | null>(null)
  // One entry per row in flight: a decision blocks only its own row.
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set())
  const [error, setError] = useState<NonNullable<DecisionState["error"]> | null>(null)
  // Tokens being resolved or already resolved. A reload that lands while a
  // decision is in flight still lists the row on the server; filtering by
  // token keeps it from coming back (its token is spent once resolved).
  const settledTokens = useRef<Set<string>>(new Set())

  const load = useCallback(() => {
    const client = getTerosClient()
    client.workspace
      .listInvitations()
      .then(({ invitations }) => {
        setInvitations(invitations.filter((i) => !settledTokens.current.has(i.inviteToken)))
      })
      .catch(() => {
        // Best-effort: a failed lookup just means no banner.
        setInvitations([])
      })
  }, [])

  useEffect(() => {
    load()
    const client = getTerosClient()
    client.on("workspace.invitations_changed", load)
    client.on("authenticated", load)
    return () => {
      client.off("workspace.invitations_changed", load)
      client.off("authenticated", load)
    }
  }, [load])

  const setBusy = (workspaceId: string, busy: boolean) =>
    setBusyIds((prev) => {
      const next = new Set(prev)
      if (busy) next.add(workspaceId)
      else next.delete(workspaceId)
      return next
    })

  const resolve = async (invitation: PendingInvitation, action: Decision) => {
    // Guard on the ref, not on state: a fast double click lands before the
    // busy state re-renders.
    if (settledTokens.current.has(invitation.inviteToken)) return
    setBusy(invitation.workspaceId, true)
    setError(null)
    settledTokens.current.add(invitation.inviteToken)
    const result = await decide(invitation.inviteToken, action)
    if (result.done) {
      setInvitations((prev) =>
        (prev ?? []).filter((i) => i.inviteToken !== invitation.inviteToken),
      )
    } else if (result.error) {
      setError(result.error)
      // A not-found token is spent for good; any other failure may be retried.
      if (result.error !== "not-found") settledTokens.current.delete(invitation.inviteToken)
      // The listed invitation is stale — reload the source of truth.
      load()
    }
    setBusy(invitation.workspaceId, false)
  }

  if (!invitations || invitations.length === 0) return null

  const tint = c.tint.a

  return (
    <View
      testID="pending-invitations-banner"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 8,
        backgroundColor: tint.bg,
        borderBottomWidth: 1,
        borderBottomColor: tint.bd,
      }}
    >
      <Ph name="envelope-open" size={16} color={tint.tx} />
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        {invitations.map((inv) => (
          <View
            key={inv.workspaceId}
            testID="invite-banner-row"
            style={{ flexDirection: "row", alignItems: "center", gap: 12 }}
          >
            <T step="sm" style={{ flex: 1, minWidth: 0 }}>
              {t("invitations.bannerTitle", {
                workspace: inv.workspaceName,
                inviter: inv.invitedBy,
              })}
            </T>
            <Btn
              testID="invite-banner-accept"
              size="sm"
              variant="primary"
              icon="check"
              disabled={busyIds.has(inv.workspaceId)}
              onPress={() => resolve(inv, "accept")}
            >
              {t("invitations.accept")}
            </Btn>
            <IconBtn
              testID="invite-banner-decline"
              icon="x"
              plain
              accessibilityLabel={t("invitations.decline")}
              disabled={busyIds.has(inv.workspaceId)}
              onPress={() => resolve(inv, "decline")}
            />
          </View>
        ))}
        {error ? (
          <T testID="invite-banner-error" step="12" tone="text2">
            {t(inviteErrorKey(error))}
          </T>
        ) : null}
      </View>
    </View>
  )
}
