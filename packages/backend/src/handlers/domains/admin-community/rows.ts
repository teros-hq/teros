/**
 * The Setup rows the Community Admin App works on, and the checks that keep
 * secrets out of its actions.
 */
import type { Requirement, SetupField, SetupStatus } from "@teros/shared"

/** A Setup field as the agent sees it: secret values are never there. @spec CADM-REQ-6 */
export type AdminRowField = Omit<SetupField, "value"> & { value?: string }

/** A Setup row as the agent sees it. @spec CADM-REQ-5 CADM-REQ-6 */
export interface AdminRow {
  id: string
  title: string
  level: Requirement["level"]
  state: Requirement["state"]
  source: Requirement["source"]
  editable: boolean
  untestable?: boolean
  reason?: Requirement["reason"]
  fix?: Requirement["fix"]
  detail?: string
  files?: string[]
  fields?: AdminRowField[]
  local?: Requirement["local"]
}

/** Rows that belong to the model providers window, which core owns (CADM-REQ-5). */
function isModelProvidersRow(r: Requirement): boolean {
  return r.fix?.kind === "open" && r.fix.where === "providers"
}

/**
 * The rows Setup shows to an admin: the feature rows of `setup.status`, the sign-in rows
 * of the Agent Apps Login tab among them, without the model providers rows.
 * @spec CADM-REQ-5
 */
export function setupRows(status: SetupStatus): Requirement[] {
  return status.requirements.filter((r) => r.kind === "feature" && !isModelProvidersRow(r))
}

/** Projects a row for the agent; a secret field only says whether it is set. @spec CADM-REQ-6 CADM-NFR-1 */
export function toAdminRow(r: Requirement): AdminRow {
  return {
    id: r.id,
    title: r.title,
    level: r.level,
    state: r.state,
    source: r.source,
    editable: r.editable === true,
    ...(r.untestable ? { untestable: true } : {}),
    ...(r.reason ? { reason: r.reason } : {}),
    ...(r.fix ? { fix: r.fix } : {}),
    ...(r.detail ? { detail: r.detail } : {}),
    ...(r.files?.length ? { files: r.files } : {}),
    ...(r.fields
      ? {
          fields: r.fields.map((f) => {
            const { value, ...rest } = f
            return f.secret ? rest : { ...rest, value: value ?? "" }
          }),
        }
      : {}),
    ...(r.local ? { local: r.local } : {}),
  }
}

/** Why a save through the admin app is refused, or null when it may go ahead. @spec CADM-REQ-6 */
export function saveProblem(
  row: Requirement | undefined,
  values: Record<string, unknown>,
): string | null {
  if (!row) return "There is no such Setup row."
  if (!row.editable || !row.fields) return "This Setup row cannot be changed from Teros."
  const byKey = new Map(row.fields.map((f) => [f.key, f]))
  for (const key of Object.keys(values)) {
    const field = byKey.get(key)
    if (!field) return `'${key}' is not a field of this row.`
    if (field.secret) {
      return `'${key}' is a secret. Secrets are never passed through the agent: show the row's form in the chat so the person types it there.`
    }
  }
  return null
}
