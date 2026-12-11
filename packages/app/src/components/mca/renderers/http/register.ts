import type { McaScreenRegistration } from '../../mca-screen'
import { HttpToolCallRenderer } from '../HttpRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.teros.http',
  name: 'HTTP Request',
  toolNames: [],
  ToolCallRenderer: HttpToolCallRenderer,
}
