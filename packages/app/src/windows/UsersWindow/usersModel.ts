import type { BadgeVariant } from "../../components/mca/primitives"
import { tokens } from "../../components/monitoring/colors"
import type { BadgeTone } from "../../components/ui/ds"
import type { UserRole, UserStatus } from "../../services/AdminApi"

// ─── Status + role meta (colour + i18n key) ───────────────────────────────────

/** User status → dot colour + i18n label key. (The monitoring `statusMeta` does
 *  not model user statuses — it would paint `suspended` green.) */
export function userStatusMeta(status: UserStatus): { color: string; labelKey: string } {
  switch (status) {
    case "active":
      return { color: tokens.success, labelKey: "windows.usersPanel.status.active" }
    case "suspended":
      return { color: tokens.error, labelKey: "windows.usersPanel.status.suspended" }
    case "pending_verification":
      return { color: tokens.warning, labelKey: "windows.usersPanel.status.pending" }
  }
}

/** User status → ds `Badge` tone (g active · r suspended · a pending). */
export function userStatusTone(status: UserStatus): BadgeTone {
  switch (status) {
    case "active":
      return "g"
    case "suspended":
      return "r"
    case "pending_verification":
      return "a"
  }
}

/**
 * Role → ds `Badge` tone. A role is not a status, so it never takes a status
 * colour (amber is what waits on you, red an error): `super` reads as info
 * violet, `admin` neutral, the rest muted.
 */
export function roleTone(role: UserRole): BadgeTone {
  switch (role) {
    case "super":
      return "i"
    case "admin":
      return "neutral"
    default:
      return "neutral"
  }
}

/** Legacy MCA Badge variant → ds `Badge` tone (for the boost-origin meta). */
export function variantTone(variant: BadgeVariant): BadgeTone {
  switch (variant) {
    case "success":
      return "g"
    case "error":
      return "r"
    case "warning":
      return "a"
    case "info":
      return "i"
    default:
      return "neutral"
  }
}

/** Role → Badge variant. `super` is highlighted (warning) so it stands out. */
export function roleBadgeVariant(role: UserRole): BadgeVariant {
  switch (role) {
    case "super":
      return "warning"
    case "admin":
      return "info"
    default:
      return "gray"
  }
}

// ─── Dates ────────────────────────────────────────────────────────────────────

/** "15 Jun 2026" — the collapsed-row date format (kept from UserCard). */
export function formatDate(iso?: string): string {
  if (!iso) return "—"
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return "—"
  return d.toLocaleDateString("en-GB", { year: "numeric", month: "short", day: "numeric" })
}

/** Compact relative time: "—" (missing), "now", "5m", "3h", "2d", else a date. */
export function formatRelative(iso?: string): string {
  if (!iso) return "—"
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return "—"
  const diff = Date.now() - t
  const mins = Math.floor(diff / 60000)
  const hours = Math.floor(diff / 3600000)
  const days = Math.floor(diff / 86400000)
  if (mins < 1) return "now"
  if (mins < 60) return `${mins}m`
  if (hours < 24) return `${hours}h`
  if (days < 30) return `${days}d`
  return formatDate(iso)
}

/** Epoch ms for sorting the "last access" column; missing/invalid sort oldest. */
export function lastAccessSortValue(iso?: string): number {
  if (!iso) return 0
  const t = new Date(iso).getTime()
  return Number.isFinite(t) ? t : 0
}

// ─── Numeric formatting (detail KPIs) ─────────────────────────────────────────

/** USD currency, max 2 decimals — the detail "total cost" KPI (kept from UserCard). */
export function formatCost(cost: number | null | undefined): string {
  if (cost == null || !Number.isFinite(cost)) return "—"
  return cost.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  })
}

/** Compact integer (e.g. "12.3K", "4.1M") — the detail "tokens" KPI. */
export function formatCompact(n: number): string {
  if (!Number.isFinite(n)) return "—"
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n)
}
