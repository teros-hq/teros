import type { McaScreenRegistration } from '../../mca-screen'
import { CalendarToolCallRenderer } from '../CalendarRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.google.calendar',
  name: 'Google Calendar',
  toolNames: [],
  ToolCallRenderer: CalendarToolCallRenderer,
}
