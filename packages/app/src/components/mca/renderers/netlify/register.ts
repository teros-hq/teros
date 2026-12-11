import type { McaScreenRegistration } from '../../mca-screen'
import { NetlifyToolCallRenderer } from '../NetlifyRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.netlify',
  name: 'Netlify',
  toolNames: [],
  ToolCallRenderer: NetlifyToolCallRenderer,
}
