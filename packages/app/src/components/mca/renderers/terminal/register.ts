import type { McaScreenRegistration } from '../../mca-screen'
import { TerminalToolCallRenderer } from './TerminalRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.teros.terminal',
  name: 'Terminal',
  toolNames: [],
  ToolCallRenderer: TerminalToolCallRenderer,
}
