import type { McaScreenRegistration } from '../../mca-screen'
import { SlackToolCallRenderer } from '../SlackRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.slack',
  name: 'Slack',
  toolNames: [],
  ToolCallRenderer: SlackToolCallRenderer,
}
