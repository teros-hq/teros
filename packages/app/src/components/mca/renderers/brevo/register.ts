import type { McaScreenRegistration } from '../../mca-screen'
import { BrevoToolCallRenderer } from '../BrevoRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.brevo',
  name: 'Brevo',
  toolNames: [],
  ToolCallRenderer: BrevoToolCallRenderer,
}
