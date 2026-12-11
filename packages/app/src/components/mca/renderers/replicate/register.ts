import type { McaScreenRegistration } from '../../mca-screen'
import { ReplicateToolCallRenderer } from '../ReplicateRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.replicate',
  name: 'Replicate',
  toolNames: [],
  ToolCallRenderer: ReplicateToolCallRenderer,
}
