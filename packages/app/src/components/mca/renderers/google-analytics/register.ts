import type { McaScreenRegistration } from '../../mca-screen'
import { GoogleAnalyticsToolCallRenderer } from '../GoogleAnalyticsRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.google.analytics',
  name: 'Google Analytics',
  toolNames: [],
  ToolCallRenderer: GoogleAnalyticsToolCallRenderer,
}
