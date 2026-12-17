/**
 * The MCA capabilities that exist today, registered as app capabilities.
 * Bootstrap calls this once. A test process may call it too: a capability
 * already registered is left as it is, so the call is safe in one process.
 * A second registration of a new object with the same id still throws
 * (`registerAppCapability`).
 *
 * @spec APPCAP-REQ-1
 * @spec APPCAP-REQ-5
 */

import { evaluatorCapability } from './evaluator';
import { feedbackAdminCapability } from './feedback-admin';
import { memoryCapability } from './memory';
import { requestsCapability } from './requests';
import { subscriptionsCapability } from './subscriptions';
import { todoCapability } from './todo';
import { workflowsCapability } from './workflows';
import type { McaActionHandler } from './index';
import { getAppCapability, registerAppCapability } from '../services/app-capability-registry';

interface McaBoundCapability {
  mcaId: string;
  actions: Record<string, McaActionHandler>;
}

/** MCA binding → app capability. The path id is the registry key, not the mcaId. */
function fromMca(id: string, capability: McaBoundCapability) {
  return {
    id,
    callerId: capability.mcaId,
    actions: capability.actions,
  };
}

const BUILTIN: Array<[string, McaBoundCapability]> = [
  ['evaluator', evaluatorCapability],
  ['feedback-admin', feedbackAdminCapability],
  ['memory', memoryCapability],
  ['requests', requestsCapability],
  ['todo', todoCapability],
  ['workflows', workflowsCapability],
  ['subscriptions', subscriptionsCapability],
];

/** @spec APPCAP-REQ-5 */
export function registerBuiltinAppCapabilities(): void {
  for (const [id, capability] of BUILTIN) {
    if (getAppCapability(id)) continue;
    registerAppCapability(fromMca(id, capability));
  }
}
