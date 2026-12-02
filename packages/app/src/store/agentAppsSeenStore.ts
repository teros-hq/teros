import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { pendingAppIds } from '../components/setup/appRequirements';
import { useEdition } from '../config/edition';
import { reportError } from '../lib/observability';
import { registerSessionStore } from './session/createSessionStore';
import { useSetupStore } from './setupStore';

const STORAGE_KEY = 'teros-agent-apps-seen';

interface AgentAppsSeenState {
  seen: string[];
  markSeen: (ids: readonly string[]) => void;
}

const noopStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

const platformStorage = () => {
  try {
    if (Platform.OS === 'web') {
      return typeof window !== 'undefined' && window.localStorage ? window.localStorage : noopStorage;
    }
    return AsyncStorage ?? noopStorage;
  } catch {
    return noopStorage;
  }
};

export const useAgentAppsSeenStore = create<AgentAppsSeenState>()(
  persist(
    (set) => ({
      seen: [],
      markSeen: (ids) =>
        set((state) => {
          const fresh = ids.filter((id) => !state.seen.includes(id));
          return fresh.length === 0 ? state : { seen: [...state.seen, ...fresh] };
        }),
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(platformStorage),
      version: 1,
      partialize: (state) => ({ seen: state.seen }),
      onRehydrateStorage: () => (_state, error) => {
        if (error) {
          reportError(error instanceof Error ? error : new Error(String(error)), {
            area: 'agentAppsSeenStore',
            extra: { phase: 'rehydrate' },
          });
        }
      },
    },
  ),
);

export function unseenPendingApps(pending: readonly string[], seen: readonly string[]): string[] {
  return pending.filter((id) => !seen.includes(id));
}

export function useAgentAppsUnseen(): boolean {
  const selfHosted = useEdition() === 'self-hosted';
  const pending = useSetupStore((s) => (selfHosted ? pendingAppIds(s.status).join('\n') : ''));
  const seen = useAgentAppsSeenStore((s) => s.seen);
  return pending !== '' && unseenPendingApps(pending.split('\n'), seen).length > 0;
}

registerSessionStore('agentAppsSeen', useAgentAppsSeenStore);
