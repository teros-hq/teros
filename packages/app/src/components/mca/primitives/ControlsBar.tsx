/**
 * ControlsBar — Renderer UX Guide v2 §8.
 *
 * Single-line action row that appears immediately BELOW the Tool Call Card when
 * `status === 'pending_permission'`. Layout (OS prototype pills):
 *
 *   [Shield] "Awaiting your approval" (flex:1, ellipsis)
 *   [Always deny · ghost danger] [Deny · sec] [Always allow · sec] [Allow · primary ✓]
 *
 * The same bar sits under the tool's own card on every surface that decides a
 * permission — the chat, the navbar sheet and the Pending approvals window
 * (PERMW-REQ-1). The four pills are always visible; the "always" pair is a rule,
 * so it reads "Always deny / Always allow".
 *
 * "Deny" and "Allow" execute immediately. "Always deny" and "Always allow"
 * show a confirmation dialog before executing, since they permanently change
 * the tool's permission state.
 *
 * The request has no expiry — it waits for the user's decision indefinitely
 * (the server-side auto-deny countdown was removed).
 *
 * The label never wraps (`numberOfLines={1}`). The pill group wraps as a
 * block onto its own line when it does not fit beside the label. When it does
 * not fit on one line at all (a phone, a narrow sheet), the bar switches to a
 * two-row grid — Deny | Allow on top, Always deny | Always allow below — so no
 * action is ever clipped and the permanent rules sit away from Allow.
 * The switch follows the bar's measured width, not the viewport, because the
 * same bar also renders in the navbar sheet and the Pending approvals window.
 *
 * The bar is rendered directly by `withPermissionSupport` as a sibling of the
 * renderer — NOT dispatched into the card body, and not via
 * PermissionControlsContext. It stays outside the card deliberately: the card is
 * collapsible, and collapsing it must never hide the decision the user has to
 * make. (The approval DETAIL does travel down the context into the card body —
 * that is information, not an action.) Renderers do not import `ControlsBar`
 * directly.
 */

import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { ViewStyle } from "react-native"
import { XStack, YStack } from "tamagui"
import { useToolDetails } from "../../../hooks/mca/useToolDetails"
import { reportMessage } from "../../../lib/observability"
import { HoldBtn } from "../../ui/ds/HoldBtn"
import { holdLabel } from "../../ui/ds/HoldBtn.types"
import { T } from "../../ui/ds/Text"
import { usePermissionCallbacks } from "../types"
import { ConfirmDialog } from "./ConfirmDialog"
import { Check, Shield, ShieldCheck, ShieldOff, X } from "./icons"
import { PillBtn } from "./Pill"
import { useColors } from "./useColors"

/** Horizontal padding of the bar (4 each side), taken off its measured width. */
const ROW_PADDING_X = 8

/**
 * Whether the four permission pills must stack into the two-row grid
 * (Deny | Allow over Always deny | Always allow) because they do not fit on one
 * line. Unknown widths keep the one-line row: null before the first layout
 * pass, and zero or less while the bar is not laid out (hidden, collapsed, or
 * a test DOM with no layout engine), where a 0 > -8 comparison would stack.
 *
 * @param rowWidth - Width available to the bar, padding excluded.
 * @param pillsWidth - Width of the four pills laid out on one line.
 * @spec PERMW-REQ-1
 */
export function shouldStackPills(rowWidth: number | null, pillsWidth: number | null): boolean {
  if (rowWidth === null || pillsWidth === null || rowWidth <= 0 || pillsWidth <= 0) return false
  return pillsWidth > rowWidth
}

export interface ControlsBarProps {
  permissionRequestId: string
  appId?: string
  toolName: string
  confirm?: { allow: string; deny: string }
  /** It destroys or reaches outside the company: Allow is held. @spec WAIT-REQ-11 */
  irreversible?: boolean
}

/** Allow. Violet when it sends something out, red when it destroys. @spec WAIT-REQ-11 */
function AllowPill({
  appId,
  toolName,
  irreversible,
  label,
  onAllow,
  style,
}: Pick<ControlsBarProps, "appId" | "toolName" | "irreversible"> & {
  label: string
  onAllow: () => void
  style?: ViewStyle
}) {
  const { t } = useTranslation()
  const { details } = useToolDetails(irreversible ? appId : undefined, [toolName])
  if (!irreversible) {
    return <PillBtn variant="primary" icon={Check} label={label} onPress={onAllow} style={style} />
  }
  return (
    <HoldBtn
      size="sm"
      tone={details[toolName]?.annotations?.outside ? "send" : "destroy"}
      onHold={onAllow}
      style={style}
      testID="permission-allow"
    >
      {holdLabel(t, label)}
    </HoldBtn>
  )
}

/** @spec PERMW-REQ-1 */
export function ControlsBar({ permissionRequestId, appId, toolName, confirm, irreversible }: ControlsBarProps) {
  const c = useColors()
  const { t } = useTranslation()
  const callbacks = usePermissionCallbacks()
  const [confirmAction, setConfirmAction] = useState<"denyAlways" | "allowAlways" | null>(null)
  // Measured on layout: the width available to the bar, and the width the four
  // pills take on one line. Both stay null until the first layout pass, so the
  // first frame renders the one-line row — the only place the pills get measured.
  const [rowWidth, setRowWidth] = useState<number | null>(null)
  const [pillsWidth, setPillsWidth] = useState<number | null>(null)

  // Fail loud when the PermissionContext is missing.
  if (!callbacks) {
    const message =
      `[ControlsBar] PermissionContext is null for tool "${toolName}" ` +
      `(requestId=${permissionRequestId}). The ControlsBar requires the ` +
      `PermissionContext provider mounted higher in the tree — usually ` +
      `via withPermissionSupport HOC. The permission UI will not render.`
    if (typeof __DEV__ !== "undefined" && __DEV__) {
      throw new Error(message)
    }
    reportMessage(message, "error", {
      area: "ControlsBar",
      extra: { toolName, permissionRequestId, appId },
    })
    return null
  }

  const handleDeny = () => callbacks.onDeny(permissionRequestId)
  const handleAllow = () => callbacks.onGrant(permissionRequestId)
  const handleDenyAlways = () => {
    if (appId) callbacks.onDenyAlways(permissionRequestId, appId, toolName)
    else callbacks.onDeny(permissionRequestId)
  }
  const handleAllowAlways = () => {
    if (appId) callbacks.onGrantAlways(permissionRequestId, appId, toolName)
    else callbacks.onGrant(permissionRequestId)
  }

  if (confirm) {
    return (
      <XStack
        paddingTop={8}
        paddingHorizontal={4}
        alignItems="center"
        gap={6}
        flexWrap="wrap"
        testID="controls-confirm"
      >
        <AllowPill
          appId={appId}
          toolName={toolName}
          irreversible={irreversible}
          label={confirm.allow}
          onAllow={handleAllow}
        />
        <PillBtn variant="sec" icon={X} label={confirm.deny} onPress={handleDeny} />
      </XStack>
    )
  }

  const awaiting = (
    <XStack flex={1} minWidth={140} alignItems="center" gap={6}>
      <Shield size={13} color={c.text3} />
      <T
        step="12"
        tone="text3"
        numberOfLines={1}
        ellipsizeMode="tail"
        style={{ flex: 1, minWidth: 0 }}
      >
        {t("mca.permission.awaiting")}
      </T>
    </XStack>
  )

  const stacked = shouldStackPills(rowWidth, pillsWidth)
  const cell = stacked ? { flex: 1 } : undefined
  const denyAlwaysPill = (
    <PillBtn
      variant="ghostDanger"
      icon={ShieldOff}
      label={t("mca.permission.denyAlways")}
      onPress={() => setConfirmAction("denyAlways")}
      style={cell}
    />
  )
  const denyPill = (
    <PillBtn
      variant="sec"
      icon={X}
      label={t("mca.permission.deny")}
      onPress={handleDeny}
      style={cell}
    />
  )
  const allowAlwaysPill = (
    <PillBtn
      variant="sec"
      icon={ShieldCheck}
      label={t("mca.permission.allowAlways")}
      onPress={() => setConfirmAction("allowAlways")}
      style={cell}
    />
  )
  const allowPill = (
    <AllowPill
      appId={appId}
      toolName={toolName}
      irreversible={irreversible}
      label={t("mca.permission.allow")}
      onAllow={handleAllow}
      style={cell}
    />
  )

  return (
    <YStack
      paddingTop={8}
      paddingHorizontal={4}
      onLayout={(e) => setRowWidth(e.nativeEvent.layout.width - ROW_PADDING_X)}
    >
      {stacked ? (
        // Narrow card (phone): the everyday decision goes on top, the
        // permanent rules below, each under its one-off twin. In the one-line
        // order "Always deny" would lead the first row and sit next to the
        // hand that reaches for Allow.
        <YStack gap={6}>
          {awaiting}
          <XStack gap={6}>
            {denyPill}
            {allowPill}
          </XStack>
          <XStack gap={6}>
            {denyAlwaysPill}
            {allowAlwaysPill}
          </XStack>
        </YStack>
      ) : (
        // Floating action row — no background, no border. Sits below the card.
        <XStack alignItems="center" gap={10} flexWrap="wrap">
          {awaiting}
          {/* flexShrink 0: the group keeps its one-line width, which is what
              onLayout measures to decide when the card is too narrow for it. */}
          <XStack
            alignItems="center"
            gap={6}
            flexShrink={0}
            onLayout={(e) => setPillsWidth(e.nativeEvent.layout.width)}
          >
            {denyAlwaysPill}
            {denyPill}
            {allowAlwaysPill}
            {allowPill}
          </XStack>
        </XStack>
      )}

      <ConfirmDialog
        visible={confirmAction !== null}
        title={t("mca.permission.confirmTitle")}
        message={
          confirmAction === "denyAlways"
            ? t("mca.permission.confirmDenyAlways")
            : confirmAction === "allowAlways"
              ? t("mca.permission.confirmAllowAlways")
              : ""
        }
        variant={confirmAction === "denyAlways" ? "deny" : "allow"}
        onConfirm={() => {
          if (confirmAction === "denyAlways") handleDenyAlways()
          else if (confirmAction === "allowAlways") handleAllowAlways()
          setConfirmAction(null)
        }}
        onCancel={() => setConfirmAction(null)}
      />
    </YStack>
  )
}
