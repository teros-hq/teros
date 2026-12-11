import type { McaScreenRegistration } from '../../mca-screen'
import { TelegramToolCallRenderer } from '../TelegramRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.telegram',
  name: 'Telegram',
  toolNames: [],
  ToolCallRenderer: TelegramToolCallRenderer,
}
