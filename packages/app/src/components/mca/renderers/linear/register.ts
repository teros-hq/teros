import type { McaScreenRegistration } from '../../mca-screen'
import { LinearToolCallRenderer } from '../LinearRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.linear',
  name: 'Linear',
  toolNames: [],
  ToolCallRenderer: LinearToolCallRenderer,
}
