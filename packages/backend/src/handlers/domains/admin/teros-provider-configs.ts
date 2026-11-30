import { NOT_AVAILABLE_IN_EDITION } from "@teros/shared"
import type { WsHandlerContext } from "@teros/shared"
import { HandlerError } from "../../../ws-framework/WsRouter"

function notAvailable() {
  return async function unavailable(_ctx: WsHandlerContext, _rawData: unknown): Promise<never> {
    throw new HandlerError(NOT_AVAILABLE_IN_EDITION, "The Teros provider is not available in this edition.")
  }
}

export function createListTerosProviderConfigsHandler(..._deps: unknown[]) {
  return notAvailable()
}

export function createCreateTerosProviderConfigHandler(..._deps: unknown[]) {
  return notAvailable()
}

export function createUpdateTerosProviderConfigHandler(..._deps: unknown[]) {
  return notAvailable()
}

export function createDeleteTerosProviderConfigHandler(..._deps: unknown[]) {
  return notAvailable()
}
