import type { McaScreenRegistration } from '../../mca-screen'
import { SanchoToolCallRenderer } from '../SanchoRenderer'

export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.sancho',
  name: 'Sancho',
  toolNames: [],
  ToolCallRenderer: SanchoToolCallRenderer,
}
