import { z } from 'zod'

/**
 * Platform contract on an app manifest. The backend reads these fields.
 * It does not branch on the app id.
 *
 * `network` has no default that adds a network. A missing or unknown value
 * is refused. Only `internal` and `egress` add a network, and a single field
 * cannot be both.
 *
 * @spec APPFLG-REQ-1
 * @spec APPFLG-REQ-2
 */

export const APP_NETWORKS = ['none', 'internal', 'egress'] as const
export type AppNetwork = (typeof APP_NETWORKS)[number]
export const AppNetworkSchema = z.enum(APP_NETWORKS)

export const APP_GRANT_HOOKS = ['mailbox'] as const
export type AppGrantHook = (typeof APP_GRANT_HOOKS)[number]
export const AppGrantHookSchema = z.enum(APP_GRANT_HOOKS)

/**
 * The network the manifest declared. Missing and unknown values throw.
 * They do not become `internal` or `egress`.
 *
 * @spec APPFLG-REQ-1
 */
export function readAppNetwork(value: unknown): AppNetwork {
  if (value === 'none' || value === 'internal' || value === 'egress') return value
  const shown = value === undefined || value === null ? 'missing' : JSON.stringify(value)
  throw new Error(
    `App network is ${shown}. It must be none, internal, or egress. A missing value does not grant internal or egress.`,
  )
}

/**
 * The grant hook the manifest declared. Absent means no hook.
 * An unknown name throws. It is not ignored and it is not run.
 *
 * @spec APPFLG-REQ-2
 */
export function readGrantHook(value: unknown): AppGrantHook | null {
  if (value === undefined || value === null) return null
  if (value === 'mailbox') return 'mailbox'
  throw new Error(`Unknown onGrant ${JSON.stringify(value)}. Allowed: mailbox.`)
}
