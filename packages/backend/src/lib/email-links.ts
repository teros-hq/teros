import { isCloudEdition } from "@teros/shared"

/** @spec DEP-REQ-15 */
export function configuredEmailOrigin(): string | undefined {
  return emailAppOrigin(process.env.APP_URL, isCloudEdition() && process.env.NODE_ENV === "production")
}

/** @spec MUW-REQ-15 @spec MUW-REQ-17 @spec DEP-REQ-15 */
export function emailAppOrigin(raw: string | undefined, hosted: boolean): string | undefined {
  if (!raw?.trim()) return
  try {
    const url = new URL(raw)
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return
    if (!["http:", "https:"].includes(url.protocol)) return
    if (hosted && (url.protocol !== "https:" ||
      !/^[a-z0-9.-]+\.teros\.ai$/.test(url.hostname))) return
    return url.origin
  } catch {
    return
  }
}

/** @spec MUW-REQ-15 @spec MUW-REQ-17 */
export function invitationUrl(origin: string, email: string, token: string): string {
  const url = new URL(origin)
  url.searchParams.set("invite_email", email)
  url.searchParams.set("invite_token", token)
  return url.href
}

/** @spec MUW-REQ-15 */
export function workspaceUrl(origin: string, workspaceId: string): string {
  return new URL(`/workspace/${encodeURIComponent(workspaceId)}`, origin).href
}

/** @spec DEP-REQ-15 */
export function notificationBanner(origin: string | undefined): string {
  const cta = origin
    ? `<a href="${origin}" target="_blank" style="display: inline-block; padding: 8px 20px; background-color: #5E6AD2; color: #FFFFFF; text-decoration: none; font-size: 13px; font-weight: 600; border-radius: 6px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">Ver en Teros &rarr;</a>`
    : ""
  return `
<!-- Teros Banner -->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#EFE9DB" style="background-color: #EFE9DB;">
  <tr>
    <td align="center" style="padding: 16px 20px;">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="max-width: 560px; width: 100%;">
        <tr>
          <td valign="middle" style="font-size: 13px; color: #18181B; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">Teros &middot; Tu espacio de trabajo con IA</td>
          <td align="right" valign="middle">
            ${cta}
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>`
}
