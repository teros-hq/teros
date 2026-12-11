/**
 * MCA registration entry.
 *
 * Screens are not listed here. Each screen is a folder under `renderers/`
 * with `register.ts`. The generated manifest imports those modules.
 *
 * @spec MCASCR-REQ-1
 * @spec MCASCR-REQ-3
 */

import { registerGeneratedMcaScreens } from './mca-screen-manifest.generated'

/**
 * Register every MCA screen the manifest imports.
 *
 * @spec MCASCR-REQ-3
 */
export function registerAllMcas(): void {
  registerGeneratedMcaScreens()
  console.log('[registerMcas] All MCAs registered')
}

let registered = false

/**
 * Register the screens once. Later calls do nothing.
 *
 * @spec MCASCR-REQ-3
 */
export function ensureMcasRegistered(): void {
  if (!registered) {
    registerAllMcas()
    registered = true
  }
}
