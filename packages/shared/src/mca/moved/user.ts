import type { McaMove } from './types';
import { relayMove } from './relay';

/**
 * The Teros apps people install themselves (and `admin.community`, a system
 * MCA of the self-hosted edition): every `mca.teros.*` MCA that is enabled
 * and in no other family. `mca.teros.remote` has no container: its relayed
 * calls run in its MCA app, where the kernel's tunnel to the paired machine
 * answers them. All `relay`: each installed app gets its own replacement,
 * and each call runs in the MCA app it replaces (AASTN-REQ-20). The test
 * `aastn-moved-installs` derives this list from the manifests.
 *
 * @spec AASTN-REQ-18
 * @spec AASTN-REQ-20
 */
export const USER_MCA_IDS = [
  'mca.teros.admin',
  'mca.teros.admin.community',
  'mca.teros.admin.email',
  'mca.teros.feedback-admin',
  'mca.teros.http',
  'mca.teros.mca-manager',
  'mca.teros.remote',
  'mca.teros.webfetch',
] as const;

export const USER_MOVES: readonly McaMove[] = USER_MCA_IDS.map(relayMove);
