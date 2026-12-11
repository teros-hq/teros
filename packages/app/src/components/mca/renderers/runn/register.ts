import type { McaScreenRegistration } from '../../mca-screen'
import { RunnToolCallRenderer } from '../RunnRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.runn',
  name: 'Runn',
  toolNames: [],
  ToolCallRenderer: RunnToolCallRenderer,
}
