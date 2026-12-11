import type { McaScreenRegistration } from '../../mca-screen'
import { FilesystemToolCallRenderer } from '../FilesystemRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.teros.filesystem',
  name: 'Filesystem',
  toolNames: [],
  ToolCallRenderer: FilesystemToolCallRenderer,
}
