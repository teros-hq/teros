import type { McaScreenRegistration } from '../../mca-screen'
import { HunterToolCallRenderer } from '../HunterRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.hunter',
  name: 'Hunter',
  toolNames: [],
  ToolCallRenderer: HunterToolCallRenderer,
}
