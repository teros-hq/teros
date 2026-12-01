import {
  ArrowRightLeft,
  Link2,
  Link2Off,
  ShieldCheck,
  ToggleLeft,
  ToggleRight,
  UserMinus,
  UserPlus,
} from "./icons"
import type React from "react"
import { XStack, YStack } from "tamagui"
import { T } from "../../ui/ds/Text"
import { colors } from "./colors"
import { useColors } from "./useColors"

export type DualAction =
  | "grant" // add access (agent ↔ resource)
  | "revoke" // remove access
  | "add-member" // workspace member joins
  | "remove-member" // workspace member leaves
  | "role-change" // update member role
  | "transfer" // ownership / scope change
  | "enable" // skill enabled on agent
  | "disable" // skill disabled on agent

interface EntitySlot {
  /** Slot visual (Avatar, IconTile, …). */
  visual: React.ReactNode
  /** Human-readable name of the resource. */
  title: string
  /** Short subtitle (role, truncated id, category…). */
  subtitle?: string
}

interface DualEntityProps {
  /** Subject entity (usually the agent or the user). */
  left: EntitySlot
  /** Entidad objeto (app, skill, workspace afectado). */
  right: EntitySlot
  /** Action type — determines the connector's icon and color. */
  action: DualAction
  /** Optional text below the connector (e.g. role after change). */
  meta?: string
}

interface ActionVisual {
  Icon: React.ComponentType<{ size?: number; color?: string }>
  color: string
  connectorStyle: "solid" | "dashed" | "dotted"
}

/**
 * Visuals per action. The colors are semantic and theme-agnostic (green/red/
 * amber/purple) — guide §5 says the semantic color is the same in
 * light and dark.
 *
 * The only color that needs to be theme-aware is `disable` (muted gray) and
 * the `transfer` accent, which are injected from `useColors()`.
 */
const ACTION_VISUAL: Record<Exclude<DualAction, "disable" | "transfer">, ActionVisual> = {
  grant: { Icon: Link2, color: colors.green, connectorStyle: "solid" },
  revoke: { Icon: Link2Off, color: colors.red, connectorStyle: "dashed" },
  "add-member": { Icon: UserPlus, color: colors.green, connectorStyle: "solid" },
  "remove-member": { Icon: UserMinus, color: colors.red, connectorStyle: "dashed" },
  "role-change": { Icon: ShieldCheck, color: colors.amber, connectorStyle: "dotted" },
  enable: { Icon: ToggleRight, color: colors.green, connectorStyle: "solid" },
}

/**
 * Primitive for operations involving 2 related entities:
 * grant/revoke access, member add/remove, role-change, transfer, toggle.
 *
 * Layout:
 *   [visual + title/subtitle]  ──────◯──────  [visual + title/subtitle]
 *                                    meta
 *
 * The central connector (icon + line on both sides) encodes the nature
 * of the action through icon + color + line style (solid/dashed/
 * dotted). Visual polarity:
 *   - solid green         = connection created (grant/add/enable)
 *   - dashed red          = broken connection (revoke/remove/disable)
 *   - dotted amber/info   = non-destructive change (role-change/transfer)
 *
 * The primitive does NOT try to infer the action from the tool name — the parent
 * renderer passes `action` explicitly. It keeps the primitive pure and
 * testable.
 */
export function DualEntity({ left, right, action, meta }: DualEntityProps): React.ReactNode {
  const c = useColors()
  const visual: ActionVisual =
    action === "disable"
      ? { Icon: ToggleLeft, color: c.text3, connectorStyle: "dashed" }
      : action === "transfer"
        ? { Icon: ArrowRightLeft, color: c.accent, connectorStyle: "dotted" }
        : ACTION_VISUAL[action]

  // 3-column grid with fixed proportions (42% / 16% / 42%). It guarantees
  // that the central connector is ALWAYS at the same horizontal coordinate
  // across tool cards, regardless of the length of each entity's text.
  // Text overflow is handled with numberOfLines={1} inside
  // each EntityHalf.
  return (
    <XStack
      alignItems="center"
      paddingHorizontal={12}
      paddingVertical={12}
      backgroundColor={c.bgStep}
      borderRadius={10}
      borderWidth={1}
      borderColor={c.border}
    >
      <XStack width="42%" justifyContent="flex-start">
        <EntityHalf slot={left} align="left" />
      </XStack>
      <XStack width="16%" justifyContent="center">
        <Connector visual={visual} meta={meta} />
      </XStack>
      <XStack width="42%" justifyContent="flex-end">
        <EntityHalf slot={right} align="right" />
      </XStack>
    </XStack>
  )
}

/**
 * Visual connector: left line + circular icon + right line + meta.
 * The line is continuous with opacity proportional to the polarity (solid =
 * full, dashed = attenuated, dotted = very attenuated) — we prefer a clean
 * line over the native `border-style: dashed/dotted` because the latter
 * renders inconsistently across platforms and with overly long dashes.
 */
function Connector({ visual, meta }: { visual: ActionVisual; meta?: string }) {
  const { Icon, color } = visual
  const lineOpacity =
    visual.connectorStyle === "solid" ? 0.6 : visual.connectorStyle === "dashed" ? 0.35 : 0.2
  return (
    <YStack alignItems="center" gap={4}>
      <XStack alignItems="center" gap={0}>
        <ConnectorLine color={color} opacity={lineOpacity} />
        <XStack
          width={30}
          height={30}
          borderRadius={15}
          backgroundColor={`${color}26`}
          alignItems="center"
          justifyContent="center"
        >
          <Icon size={15} color={color} />
        </XStack>
        <ConnectorLine color={color} opacity={lineOpacity} />
      </XStack>
      {meta && (
        <T step="code" tone="text3" numberOfLines={1} style={{ fontSize: 10, lineHeight: 12 }}>
          {meta}
        </T>
      )}
    </YStack>
  )
}

function ConnectorLine({ color, opacity }: { color: string; opacity: number }) {
  return (
    <XStack
      width={18}
      height={0}
      borderBottomWidth={1.5}
      borderBottomColor={color}
      opacity={opacity}
    />
  )
}

function EntityHalf({ slot, align = "left" }: { slot: EntitySlot; align?: "left" | "right" }) {
  const textAlign = align === "right" ? "right" : "left"
  return (
    <XStack
      flex={1}
      gap={8}
      alignItems="center"
      justifyContent={align === "right" ? "flex-end" : "flex-start"}
      minWidth={0}
    >
      {align === "left" && slot.visual}
      <YStack
        flex={1}
        gap={2}
        alignItems={align === "right" ? "flex-end" : "flex-start"}
        minWidth={0}
      >
        <T step="sm" numberOfLines={1} style={{ textAlign }}>
          {slot.title}
        </T>
        {slot.subtitle && (
          <T
            step="code"
            tone="text3"
            numberOfLines={1}
            style={{ fontSize: 11, lineHeight: 14, textAlign }}
          >
            {slot.subtitle}
          </T>
        )}
      </YStack>
      {align === "right" && slot.visual}
    </XStack>
  )
}

/**
 * Suggested verb → action derivation for renderers that want to couple
 * the ActionBadge and the DualEntity from the same tool name without keeping two
 * tables. Exported separately so consumers are not forced to use it.
 */
export function dualActionForVerb(
  verb: "granted" | "revoked" | "added" | "removed" | "enabled" | "disabled" | "updated",
): DualAction {
  if (verb === "granted") return "grant"
  if (verb === "revoked") return "revoke"
  if (verb === "added") return "add-member"
  if (verb === "removed") return "remove-member"
  if (verb === "enabled") return "enable"
  if (verb === "disabled") return "disable"
  return "role-change"
}
