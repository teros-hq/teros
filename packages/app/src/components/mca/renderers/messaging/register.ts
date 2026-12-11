import type { McaScreenRegistration } from '../../mca-screen'
import { MessagingToolCallRenderer } from '../MessagingRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.teros.messaging',
  name: 'Messaging',
  toolNames: [],
  ToolCallRenderer: MessagingToolCallRenderer,
}
