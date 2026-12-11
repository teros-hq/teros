import type { McaScreenRegistration } from '../../mca-screen'
import { GitHubToolCallRenderer } from './GitHubRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.github',
  name: 'GitHub',
  toolNames: [],
  ToolCallRenderer: GitHubToolCallRenderer,
}
