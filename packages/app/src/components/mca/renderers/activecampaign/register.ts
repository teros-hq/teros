import type { McaScreenRegistration } from '../../mca-screen'
import { ActiveCampaignToolCallRenderer } from '../ActiveCampaignRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.activecampaign',
  name: 'ActiveCampaign',
  toolNames: [],
  ToolCallRenderer: ActiveCampaignToolCallRenderer,
}
