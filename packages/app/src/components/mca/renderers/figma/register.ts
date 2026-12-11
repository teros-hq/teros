import type { McaScreenRegistration } from '../../mca-screen'
import { FigmaToolCallRenderer } from '../FigmaRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.figma',
  name: 'Figma',
  toolNames: [],
  ToolCallRenderer: FigmaToolCallRenderer,
}
