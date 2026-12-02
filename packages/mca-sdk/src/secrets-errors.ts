/**
 * Errors for a secrets lookup that finds nothing (TCR-REQ-14).
 *
 * They carry a code and a "What to do" line — the classified shape MCAs pass
 * through unchanged (e.g. mca.github's REST wrapper) — so the agent reads
 * "this app cannot run here, explain it" instead of a bare error it retries
 * with other tools of the same app. The agent never connects or configures
 * the app itself: the person does it in Teros. The original text stays after
 * the code.
 */

/**
 * The app's server-side configuration (system secrets) is missing: an admin must set it up.
 *
 * @param detail - The backend's own text, kept after the code.
 * @spec TCR-REQ-14
 */
export function systemSecretsMissingError(detail: string | undefined): Error {
  return new Error(
    `[APP_NOT_CONFIGURED] ${detail || "No system secrets available"}\n` +
      "What to do: This app is not configured on this Teros server; an admin has to set it up. " +
      "Every tool of this app fails the same way: do not call any other tool of this app. " +
      "Tell the person what you needed it for and that an admin has to configure it.",
  )
}

/**
 * The person has not connected this app (no user credentials).
 *
 * @param detail - The backend's own text, kept after the code.
 * @spec TCR-REQ-14
 */
export function userSecretsMissingError(detail: string | undefined): Error {
  return new Error(
    `[AUTH_REQUIRED] ${detail || "No user secrets available"}\n` +
      "What to do: The person has not connected this app. Every tool of this app fails the same way: " +
      "do not call any other tool of this app. Tell the person what you needed it for and that " +
      "they connect the app themselves in Teros (Apps).",
  )
}
