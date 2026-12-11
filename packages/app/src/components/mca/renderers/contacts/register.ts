import type { McaScreenRegistration } from '../../mca-screen'
import { ContactsToolCallRenderer } from '../ContactsRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.google.contacts',
  name: 'Google Contacts',
  toolNames: [],
  ToolCallRenderer: ContactsToolCallRenderer,
}
