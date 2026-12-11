import type { McaScreenRegistration } from '../../mca-screen'
import { TwilioToolCallRenderer } from '../TwilioRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.twilio',
  name: 'Twilio',
  toolNames: [],
  ToolCallRenderer: TwilioToolCallRenderer,
}
