import type { McaScreenRegistration } from '../../mca-screen'
import { AutomateToolCallRenderer } from './index'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.teros.automate',
  name: 'Automate',
  toolNames: [],
  ToolCallRenderer: AutomateToolCallRenderer,
}
