import type { McaScreenRegistration } from '../../mca-screen'
import { RemoteToolCallRenderer } from '../RemoteRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.teros.remote',
  name: 'Remote',
  toolNames: [],
  ToolCallRenderer: RemoteToolCallRenderer,
}
