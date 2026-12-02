/**
 * Workspace Context
 *
 * Provides workspace ready state to child components
 *
 * Lives in src/contexts (not inside app/) so expo-router does not treat it
 * as a route — a non-component file under app/ triggered the
 * "Route ... is missing the required default export" router warning.
 */

import { createContext, useContext } from 'react';

interface WorkspaceContextValue {
  isReady: boolean;
}

export const WorkspaceContext = createContext<WorkspaceContextValue>({ isReady: false });

/**
 * Hook to check if the workspace is fully loaded and ready
 */
export function useWorkspaceReady(): boolean {
  return useContext(WorkspaceContext).isReady;
}
