import type { McaScreenRegistration } from '../../mca-screen'
import { PerplexityToolCallRenderer } from '../PerplexityRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.perplexity',
  name: 'Perplexity',
  toolNames: [],
  ToolCallRenderer: PerplexityToolCallRenderer,
}
