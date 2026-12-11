import type { McaScreenRegistration } from '../../mca-screen'
import { NotionToolCallRenderer } from '../NotionRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.notion',
  name: 'Notion',
  toolNames: [],
  ToolCallRenderer: NotionToolCallRenderer,
}
