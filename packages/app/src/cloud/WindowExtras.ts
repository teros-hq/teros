import type { windowRegistry } from "../services/windowRegistry"

export const CLOUD_WINDOW_TYPES: string[] = []

export const CLOUD_STATELESS_WINDOW_TYPES: string[] = []

export function registerCloudWindows(_registry: typeof windowRegistry): void {}
