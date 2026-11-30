import type { Transport } from "../services/transport/types"

export function installCloudApis(_client: object, _transport: Transport): void {}

export const CLOUD_FORWARD_EVENTS: string[] = ["automate.run-recorded"]
