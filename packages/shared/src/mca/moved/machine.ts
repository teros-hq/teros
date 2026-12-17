import type { McaMove } from './types';

/**
 * Machine-bound MCAs (bash, terminal, filesystem, file-processor, browser, ui),
 * all in `relay` mode: each needs its own image, binaries or mounts, so its
 * calls keep running in its container. `bash` and `terminal` are one
 * capability: list both ids to move it.
 *
 * @spec AASTN-REQ-18
 */
export const MACHINE_MOVES: readonly McaMove[] = [
  { mcaId: 'mca.teros.bash', appId: 'app.teros.bash', mode: 'relay' },
  { mcaId: 'mca.teros.terminal', appId: 'app.teros.terminal', mode: 'relay' },
  { mcaId: 'mca.teros.filesystem', appId: 'app.teros.filesystem', mode: 'relay' },
  { mcaId: 'mca.teros.file-processor', appId: 'app.teros.file-processor', mode: 'relay' },
  { mcaId: 'mca.teros.browser', appId: 'app.teros.browser', mode: 'relay' },
  { mcaId: 'mca.teros.ui', appId: 'app.teros.ui', mode: 'relay' },
];
