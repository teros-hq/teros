import type { McaScreenRegistration } from '../../mca-screen'
import { PostizToolCallRenderer } from '../PostizRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.postiz',
  name: 'Postiz',
  toolNames: [],
  ToolCallRenderer: PostizToolCallRenderer,
}
