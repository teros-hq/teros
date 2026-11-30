/**
 * Whose credentials an installed app uses (MUW-REQ-29).
 *
 * An installed app has one set of credentials: those of the member who
 * installed it. Every path — connect, disconnect, status, the agents'
 * management tools and tool execution — stores and reads them under that
 * member, whoever performs the action or uses the app, and only that member
 * may change them. There is no per-user credential of an app: a member who
 * wants their own account installs their own app.
 */
import type { App } from '../types/database';

/**
 * The user an app's credentials are stored under: the member who installed
 * it. Undefined when the app has no installer on record — such an app has no
 * credentials.
 * @spec MUW-REQ-29
 */
export function credentialUserOf(app: Pick<App, 'installedBy'>): string | undefined {
  return typeof app.installedBy === 'string' && app.installedBy !== '' ? app.installedBy : undefined;
}

/**
 * Whether `actingUserId` may connect, disconnect or rewrite the credentials
 * of the app: only the member who installed it.
 * @spec MUW-REQ-29
 */
export function canChangeCredentials(app: Pick<App, 'installedBy'>, actingUserId: string): boolean {
  return credentialUserOf(app) === actingUserId;
}

/** The refusal text for a credential change by someone other than the installer. */
export const NOT_INSTALLER_MESSAGE = 'Only the member who installed this app can change its credentials';
