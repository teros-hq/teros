import type { McaScreenRegistration } from '../../mca-screen'
import { RailwayToolCallRenderer } from '../RailwayRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.railway',
  name: 'Railway',
  toolNames: [],
  ToolCallRenderer: RailwayToolCallRenderer,
}
