import type { RegisteredMca } from './types'

/**
 * What one MCA screen folder exports. The generated manifest is the only
 * module that turns these into `McaRegistry.register` calls.
 *
 * @spec MCASCR-REQ-1
 */
export type McaScreenRegistration = RegisteredMca
