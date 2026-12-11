import type { McaScreenRegistration } from '../../mca-screen'
import { CanvaToolCallRenderer } from '../CanvaRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.canva',
  name: 'Canva',
  toolNames: [],
  ToolCallRenderer: CanvaToolCallRenderer,
}
