import type { McaMove } from './types';

/**
 * MCAs the Station runs with their own handlers (`handlers` mode), by their
 * module's path inside the MCAs directory. @spec AASTN-REQ-18
 */
export const HANDLERS_MOVES: readonly McaMove[] = [
  {
    mcaId: 'mca.teros.datetime',
    appId: 'app.teros.datetime',
    mode: 'handlers',
    handlers: 'mca.teros.datetime/src/tools/index.ts',
    flag: 'agent-apps.moved.datetime',
    native: '@agentapps/app.teros.datetime',
  },
  {
    mcaId: 'mca.teros.guide',
    appId: 'app.teros.guide',
    mode: 'handlers',
    handlers: 'mca.teros.guide/src/tools/index.ts',
    native: '@agentapps/app.teros.guide',
  },
];
