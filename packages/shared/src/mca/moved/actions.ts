import type { McaMove } from './types';

/** MCAs that front kernel actions (todo-list, memory, workflows, requests). @spec AASTN-REQ-18 */
export const ACTIONS_MOVES: readonly McaMove[] = [
  { mcaId: 'mca.teros.todo-list', appId: 'app.teros.todo-list', mode: 'relay' },
  { mcaId: 'mca.teros.memory', appId: 'app.teros.memory', mode: 'relay' },
  { mcaId: 'mca.teros.workflows', appId: 'app.teros.workflows', mode: 'relay' },
  { mcaId: 'mca.teros.requests', appId: 'app.teros.requests', mode: 'relay' },
];
