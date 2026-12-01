import {
  Archive,
  ArrowDownToLine,
  Ban,
  Check,
  Edit3,
  Link2,
  Link2Off,
  Pencil,
  Power,
  PowerOff,
  Trash2,
  UserMinus,
  UserPlus,
} from "./icons"
import type React from "react"
import { Badge, type BadgeVariant, useBadgeColor } from "./Badge"

/**
 * Canonical action verbs supported. They cover the catalog of CRUD
 * + access control operations that repeats across MCAs. New verbs are added to
 * the `VERB_STYLE` table below; no silent fallback — a verb outside
 * the table is painted as 'gray' with the literal text.
 */
export type ActionVerb =
  | "created"
  | "updated"
  | "deleted"
  | "archived"
  | "renamed"
  | "installed"
  | "uninstalled"
  | "granted"
  | "revoked"
  | "added"
  | "removed"
  | "enabled"
  | "disabled"

interface ActionBadgeProps {
  verb: ActionVerb
  size?: "sm" | "md"
}

interface VerbStyle {
  text: string
  variant: BadgeVariant
  Icon: React.ComponentType<{ size?: number; color?: string }>
}

const VERB_STYLE: Record<ActionVerb, VerbStyle> = {
  // positive (creation / link / enablement)
  created: { text: "created", variant: "success", Icon: Check },
  installed: { text: "installed", variant: "success", Icon: ArrowDownToLine },
  granted: { text: "granted", variant: "success", Icon: Link2 },
  added: { text: "added", variant: "success", Icon: UserPlus },
  enabled: { text: "enabled", variant: "info", Icon: Power },

  // mutation
  updated: { text: "updated", variant: "warning", Icon: Edit3 },
  renamed: { text: "renamed", variant: "warning", Icon: Pencil },

  // destructive
  deleted: { text: "deleted", variant: "error", Icon: Trash2 },
  uninstalled: { text: "uninstalled", variant: "error", Icon: Ban },
  revoked: { text: "revoked", variant: "error", Icon: Link2Off },
  removed: { text: "removed", variant: "error", Icon: UserMinus },

  // inert / paused
  archived: { text: "archived", variant: "gray", Icon: Archive },
  disabled: { text: "disabled", variant: "gray", Icon: PowerOff },
}

/**
 * Semantic badge for the verb of an executed action (create/update/
 * delete/grant/revoke/…). It combines icon + text + color to encode
 * three times the nature of the action:
 *   - color     → polarity (green=positive, amber=mutation, red=destructive, gray=inert)
 *   - icon      → specific type (link, trash, power, pencil, …)
 *   - text      → literal verb
 *
 * Usage:
 *   <ActionBadge verb="created" />
 *   <ActionBadge verb="archived" size="md" />
 */
export function ActionBadge({ verb, size = "sm" }: ActionBadgeProps) {
  const style = VERB_STYLE[verb]
  const fg = useBadgeColor(style.variant)
  const { Icon } = style
  return (
    <Badge
      text={style.text}
      variant={style.variant}
      cap
      icon={<Icon size={size === "md" ? 12 : 10} color={fg} />}
    />
  )
}
