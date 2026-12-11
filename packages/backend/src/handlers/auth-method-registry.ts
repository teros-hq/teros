import type { AuthMessage } from '@teros/shared'
import type { AuthResult } from './auth-handler'

/**
 * Validators for websocket auth methods. A method is reached only when
 * something registered that name. There is no default method.
 *
 * @spec AUTHREG-REQ-1
 * @spec AUTHREG-REQ-2
 */
export type AuthMethodMetadata = {
  userAgent?: string
  ipAddress?: string
  devAutologin?: boolean
}

export type AuthMethodValidator = (
  message: AuthMessage & Record<string, unknown>,
  metadata?: AuthMethodMetadata,
) => Promise<AuthResult>

export class AuthMethodRegistry {
  private readonly methods = new Map<string, AuthMethodValidator>()

  /** @spec AUTHREG-REQ-1 */
  register(name: string, validator: AuthMethodValidator): void {
    const id = name.trim()
    if (!id) {
      throw new Error('Auth method name is required')
    }
    this.methods.set(id, validator)
  }

  /** @spec AUTHREG-REQ-2 */
  get(name: string | undefined): AuthMethodValidator | undefined {
    if (!name) return undefined
    return this.methods.get(name)
  }
}
