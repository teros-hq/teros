import type { McaScreenRegistration } from '../../mca-screen'
import { ElevenLabsToolCallRenderer } from '../ElevenLabsRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.elevenlabs',
  name: 'ElevenLabs',
  toolNames: [],
  ToolCallRenderer: ElevenLabsToolCallRenderer,
}
