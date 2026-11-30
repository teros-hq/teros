/**
 * navbar.update — rename, change presentation (row/widget/integrated) or enable/disable a pin.
 * @spec NAV-REQ-10, NAV-REQ-25
 */
import { HandlerError } from '../../../ws-framework/WsRouter'
import type { WsHandlerContext } from '@teros/shared'
import type { NavbarPinsService } from '../../../services/navbar-pins-service'
import type { NavbarPinDisplay } from '../../../types/database'

const DISPLAYS: ReadonlyArray<NavbarPinDisplay> = ['row', 'widget', 'integrated']

/** @spec NAV-REQ-10 */
export function createUpdatePinHandler(navbarPinsService: NavbarPinsService) {
  return async function updatePin(ctx: WsHandlerContext, rawData: unknown) {
    const data = rawData as { pinId?: string; label?: string; display?: NavbarPinDisplay; enabled?: boolean }
    if (!data?.pinId) throw new HandlerError('MISSING_PIN_ID', 'pinId is required')
    if (data.display && !DISPLAYS.includes(data.display)) throw new HandlerError('INVALID_DISPLAY', 'display must be row, widget or integrated')
    const pin = await navbarPinsService.update(
      data.pinId,
      { label: data.label, display: data.display, enabled: data.enabled },
      ctx.userId,
    )
    return { pin }
  }
}
