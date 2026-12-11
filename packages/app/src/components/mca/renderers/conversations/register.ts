import type { McaScreenRegistration } from '../../mca-screen'
import { ConversationsToolCallRenderer } from '../ConversationsRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.teros.conversations',
  name: 'Conversations',
  toolNames: [],
  ToolCallRenderer: ConversationsToolCallRenderer,
}
