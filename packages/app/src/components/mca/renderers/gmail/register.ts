import type { McaScreenRegistration } from '../../mca-screen'
import { GmailToolCallRenderer } from '../GmailRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.google.gmail',
  name: 'Gmail',
  toolNames: [],
  ToolCallRenderer: GmailToolCallRenderer,
}
