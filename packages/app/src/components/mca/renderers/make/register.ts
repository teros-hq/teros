import type { McaScreenRegistration } from '../../mca-screen'
import { MakeToolCallRenderer } from '../MakeRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.make',
  name: 'Make',
  toolNames: [],
  ToolCallRenderer: MakeToolCallRenderer,
}
