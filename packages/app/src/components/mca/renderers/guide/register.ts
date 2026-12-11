import type { McaScreenRegistration } from '../../mca-screen'
import { GuideToolCallRenderer } from '../GuideRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.teros.guide',
  name: 'Teros Guide',
  toolNames: [],
  ToolCallRenderer: GuideToolCallRenderer,
}
