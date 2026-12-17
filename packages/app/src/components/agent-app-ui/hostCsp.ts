/**
 * The CSP of an Agent App's surface: the manifest's, plus Teros's own origin
 * for images only. An App shows Teros's data, such as agents' avatars that
 * `app.teros.core` gives it, and those images live on this Teros, whose
 * address no manifest can know. Nothing else is widened: no script, style or
 * connection reaches Teros.
 *
 * @spec AAUI-REQ-9
 */

import type { surfaceCsp } from "@agentapps/ui-runtime-web"

type UiCsp = NonNullable<Parameters<typeof surfaceCsp>[0]>

/** The origin of `url`, or null when it is not an http(s) URL. */
function originOf(url: string): string | null {
  try {
    const u = new URL(url)
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null
  } catch {
    return null
  }
}

/** @spec AAUI-REQ-9 */
export function hostSurfaceCsp(csp: UiCsp | undefined, terosUrl: string): UiCsp | undefined {
  const origin = originOf(terosUrl)
  if (!origin) return csp
  const resources = csp?.resourceDomains ?? []
  if (resources.includes(origin)) return csp
  return { ...(csp ?? {}), resourceDomains: [...resources, origin] }
}
