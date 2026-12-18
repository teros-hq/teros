/**
 * What Teros's access and permission code needs from the Stations: for apps
 * a Station serves, the permissions of agents are their Policies in the
 * Station (AASTN-REQ-6), not Teros documents.
 *
 * `McaService` is built in many places; the one `AgentAppsBridge` of the
 * process registers itself here when the container builds it (only when a
 * Station is configured, AAHOST-REQ-2). With none registered, nothing is a
 * Station app and every app keeps Teros's own permissions.
 */

import type { ToolPermission } from '../types/database';

/** An installed app as the Station operations need it. */
export interface StationAppRef {
  appId: string;
  mcaId: string;
  name: string;
  ownerId: string;
}

/** @spec AASTN-REQ-6 */
export interface StationAccess {
  /** Whether a Station serves this catalog app. */
  servesApp(mcaId: string): boolean;
  /**
   * Create the agent's Policy unless it has one, and give it the
   * installation's permissions (seeded from the tools' annotations) for the
   * tools it has no Rule for.
   */
  ensureAgentPolicy(agentId: string, app: StationAppRef): Promise<void>;
  /** ensureAgentPolicy for every agent with access to a Station app (at boot). */
  syncAllPolicies(): Promise<void>;
  /** Remove the agent's Rules on this installation. */
  removeAgentInstallation(agentId: string, app: StationAppRef): Promise<void>;
  /** Delete the agent's whole Policy (the agent is deleted). */
  deleteAgentPolicy(agentId: string, app: StationAppRef): Promise<void>;
  /** Write a tool's permission as a Rule on the installation in each agent's Policy. */
  setToolPermission(
    app: StationAppRef,
    toolName: string,
    permission: ToolPermission,
    agentIds: string[],
  ): Promise<void>;
  /** Write every tool's permission of the installation, in each agent's Policy. */
  setAllToolPermissions(app: StationAppRef, permission: ToolPermission, agentIds: string[]): Promise<void>;
}

let current: StationAccess | null = null;

/** Register (or, with null, remove) the process's Station access. */
export function setStationAccess(access: StationAccess | null): void {
  current = access;
}

/** The process's Station access, if a Station is configured. */
export function currentStationAccess(): StationAccess | null {
  return current;
}

/**
 * The Station access when this app is served by a Station, else null.
 *
 * @spec AASTN-REQ-6
 */
export function stationAccessFor(mcaId: string): StationAccess | null {
  return current?.servesApp(mcaId) ? current : null;
}
