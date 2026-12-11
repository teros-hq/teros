import type { McaScreenRegistration } from '../../mca-screen'
import { DriveToolCallRenderer } from '../DriveRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.google.drive',
  name: 'Google Drive',
  toolNames: [],
  ToolCallRenderer: DriveToolCallRenderer,
}
