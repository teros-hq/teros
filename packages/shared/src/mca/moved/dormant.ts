import type { McaMove } from './types';
import { relayMove } from './relay';

/**
 * The MCAs their manifests disable. An instance enables them with the
 * setting `TEROS_ENABLE_MCAS` (AASTN-REQ-21); where enabled and listed they
 * move like any user app, in `relay` mode (AASTN-REQ-20). The test
 * `aastn-moved-installs` derives this list from the manifests.
 *
 * @spec AASTN-REQ-21
 */
export const DORMANT_MCA_IDS = ['mca.monday', 'mca.sentry', 'mca.teros.email', 'mca.todoist'] as const;

export const DORMANT_MOVES: readonly McaMove[] = DORMANT_MCA_IDS.map(relayMove);
