import type { McaMove } from './types';

/**
 * mca.teros.core. Its relay tools join `app.teros.core`, which keeps its own
 * `list-agents` and `list-work` for every installation (AASTN-REQ-12,
 * AAWORK-REQ-1). @spec AASTN-REQ-18
 */
export const CORE_MOVES: readonly McaMove[] = [
  { mcaId: 'mca.teros.core', appId: 'app.teros.core', mode: 'relay', ownTools: ['list-agents', 'list-work'] },
];
