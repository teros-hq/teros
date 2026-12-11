import type { McaScreenRegistration } from '../../mca-screen'
import { BrowserbaseToolCallRenderer } from '../BrowserbaseRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.browserbase',
  name: 'Browserbase',
  toolNames: [],
  ToolCallRenderer: BrowserbaseToolCallRenderer,
}
