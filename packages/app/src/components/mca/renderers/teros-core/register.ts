import type { McaScreenRegistration } from '../../mca-screen'
import { TerosCoreToolCallRenderer } from '../TerosCoreRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.teros.core',
  name: 'Teros Core',
  toolNames: [],
  ToolCallRenderer: TerosCoreToolCallRenderer,
}
