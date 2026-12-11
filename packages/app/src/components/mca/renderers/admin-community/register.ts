import type { McaScreenRegistration } from '../../mca-screen'
import { AdminCommunityToolCallRenderer } from '../AdminCommunityRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.teros.admin.community',
  name: 'Teros Admin',
  toolNames: [],
  ToolCallRenderer: AdminCommunityToolCallRenderer,
}
