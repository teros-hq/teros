import type { McaScreenRegistration } from '../../mca-screen'
import { BoardToolCallRenderer } from '../BoardRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreens: McaScreenRegistration[] = [
  {
    mcaId: 'mca.teros.board-manager',
    name: 'Board Manager',
    toolNames: [],
    ToolCallRenderer: BoardToolCallRenderer,
  },
  {
    mcaId: 'mca.teros.board-runner',
    name: 'Board Runner',
    toolNames: [],
    ToolCallRenderer: BoardToolCallRenderer,
  },
]
