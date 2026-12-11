import { HandlerError } from '../../../ws-framework/WsRouter'

/**
 * Refusal when an admin create request does not name an owner.
 * The admin API does not substitute `system` or any other owner.
 *
 * @spec SYSOWN-REQ-1
 */
export const OWNER_ID_REQUIRED =
  'ownerId is required. The admin API does not assign an owner.'

/**
 * The owner id on an admin create request. Blank is missing.
 *
 * @spec SYSOWN-REQ-1
 */
export function requireOwnerId(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HandlerError('VALIDATION_ERROR', OWNER_ID_REQUIRED)
  }
  return value.trim()
}
