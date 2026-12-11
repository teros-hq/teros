import type { McaScreenRegistration } from '../../mca-screen'
import { Context7ToolCallRenderer } from '../Context7Renderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.context7',
  name: 'Context7',
  toolNames: [],
  ToolCallRenderer: Context7ToolCallRenderer,
}
