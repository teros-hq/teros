import type { McaScreenRegistration } from '../../mca-screen'
import { RenderToolCallRenderer } from '../RenderRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.render',
  name: 'Render',
  toolNames: [],
  ToolCallRenderer: RenderToolCallRenderer,
}
