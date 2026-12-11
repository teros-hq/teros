/**
 * The workspace id a save or a list may send to the backend.
 * A missing or blank id is not a workspace, and the caller must not
 * substitute an empty string.
 *
 * @spec CHATWS-REQ-2
 */
export function workspaceForCall(
  explicit: string | null | undefined,
  active?: string | null | undefined,
): string | null {
  const id = (explicit ?? active ?? "").trim()
  return id.length > 0 ? id : null
}
