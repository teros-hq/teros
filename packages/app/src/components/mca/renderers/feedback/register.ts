import type { McaScreenRegistration } from '../../mca-screen'
import { FeedbackToolCallRenderer } from '../FeedbackRenderer'

export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.teros.feedback',
  name: 'Feedback',
  toolNames: [],
  ToolCallRenderer: FeedbackToolCallRenderer,
}
