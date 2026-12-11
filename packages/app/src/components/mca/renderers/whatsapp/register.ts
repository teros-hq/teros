import type { McaScreenRegistration } from '../../mca-screen'
import { WhatsappToolCallRenderer } from '../WhatsappRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.whatsapp',
  name: 'WhatsApp',
  toolNames: [],
  ToolCallRenderer: WhatsappToolCallRenderer,
}
