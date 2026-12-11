import type { McaScreenRegistration } from '../../mca-screen'
import { BashToolCallRenderer } from '../BashRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.teros.bash',
  name: 'Command',
  toolNames: [],
  ToolCallRenderer: BashToolCallRenderer,
}
