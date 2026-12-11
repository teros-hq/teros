import type { McaScreenRegistration } from '../../mca-screen'
import { OutlookToolCallRenderer } from '../OutlookRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.microsoft.outlook',
  name: 'Outlook',
  toolNames: [],
  ToolCallRenderer: OutlookToolCallRenderer,
}
