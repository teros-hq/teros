import type { McaMove } from './types';

/** MCAs that front the kernel over its WebSocket (automate, conversations, messaging, feedback). @spec AASTN-REQ-18 */
export const WS_MOVES: readonly McaMove[] = [
  { mcaId: 'mca.teros.automate', appId: 'app.teros.automate', mode: 'relay' },
  { mcaId: 'mca.teros.conversations', appId: 'app.teros.conversations', mode: 'relay' },
  { mcaId: 'mca.teros.messaging', appId: 'app.teros.messaging', mode: 'relay' },
  { mcaId: 'mca.teros.feedback', appId: 'app.teros.feedback', mode: 'relay' },
];
