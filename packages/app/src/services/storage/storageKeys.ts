/**
 * storageKeys.ts
 *
 * Centralized registry of all storage keys and their semantic domain.
 * The domain determines which driver each key uses (see StorageRegistry).
 *
 * Dominios:
 *   auth          → localStorage / SecureStore. On native, stores user + sessionToken
 *                   (SecureStore is safe from XSS). On web, stores only the non-sensitive
 *                   user profile — the sessionToken is kept in-memory only (Zustand state)
 *                   to prevent XSS exfiltration via localStorage.
 *   user-settings → localStorage / AsyncStorage. Global user preferences.
 *                   Candidates to be synced with the backend in the future.
 *   ui-state      → localStorage / AsyncStorage. UI state that applies to all tabs.
 *   tab-state     → sessionStorage / InMemory. Per-tab state, dies when the tab closes.
 *   persisted     → PersistedDriver (backend WS). Synced across devices.
 */

export const STORAGE_KEYS = {
  // ── auth ──────────────────────────────────────────────────────────────────
  AUTH:                 'teros-auth',

  // ── user settings ─────────────────────────────────────────────────────────
  NAVBAR_EXPANDED:      'teros_navbar_expanded',
  NAVBAR_HIDDEN:        'teros_navbar_hidden',
  VIM_MODE:             'code-editor:vim-mode',
  SHOW_SUB_CONVS:       'teros:show-sub-conversations',
  GETTING_STARTED:      'teros-getting-started-dismissed',
  VOICE_EARCONS:        'teros_voice_earcons',

  // ── ui state ──────────────────────────────────────────────────────────────
  MESSAGE_DRAFTS:              'teros_message_drafts',
  LAST_ACTIVE_WORKSPACE:       'teros_last_active_workspace_id',
  LAST_ACTIVE_DESKTOP_INDEX:   'teros_last_active_desktop_index',
  // F5e: the floating voice orb's resting position (viewport coords, web)
  VOICE_ORB_POS:               'teros_voice_orb_pos',
  // UI State report (spec 20261022_ui-state-mca.md): stable per-client device id
  DEVICE_ID:                   'teros.deviceId',

  // ── tab state ─────────────────────────────────────────────────────────────
  ACTIVE_WORKSPACE:     'teros_active_workspace_id',
  ACTIVE_DESKTOP_INDEX: 'teros_active_desktop_index',
  VOICE_SESSION:        'teros_voice_session',

  // ── persisted (backend WS, per workspaceId) ──────────────────────────────
  WORKSPACE_LAYOUT:     'teros_workspace_layout',
  // Focus mode keeps its own layout, so it never writes the one above (FOCUS-REQ-5)
  FOCUS_LAYOUT:         'teros_focus_layout',
} as const

export type StorageKey = typeof STORAGE_KEYS[keyof typeof STORAGE_KEYS]

export type StorageDomain = 'auth' | 'user-settings' | 'ui-state' | 'tab-state' | 'persisted'

/**
 * Explicit key → domain mapping.
 * TypeScript forces every new key to declare its domain. If one is missing, it does not compile.
 */
export const KEY_DOMAIN: Record<StorageKey, StorageDomain> = {
  [STORAGE_KEYS.AUTH]:                 'auth',
  [STORAGE_KEYS.NAVBAR_EXPANDED]:      'user-settings',
  [STORAGE_KEYS.NAVBAR_HIDDEN]:        'user-settings',
  [STORAGE_KEYS.VIM_MODE]:             'user-settings',
  [STORAGE_KEYS.SHOW_SUB_CONVS]:       'user-settings',
  [STORAGE_KEYS.GETTING_STARTED]:      'user-settings',
  [STORAGE_KEYS.VOICE_EARCONS]:        'user-settings',
  [STORAGE_KEYS.MESSAGE_DRAFTS]:              'ui-state',
  [STORAGE_KEYS.LAST_ACTIVE_WORKSPACE]:       'ui-state',
  [STORAGE_KEYS.LAST_ACTIVE_DESKTOP_INDEX]:   'ui-state',
  [STORAGE_KEYS.VOICE_ORB_POS]:               'ui-state',
  [STORAGE_KEYS.DEVICE_ID]:                   'ui-state',
  [STORAGE_KEYS.ACTIVE_WORKSPACE]:            'tab-state',
  [STORAGE_KEYS.ACTIVE_DESKTOP_INDEX]:        'tab-state',
  [STORAGE_KEYS.VOICE_SESSION]:        'tab-state',
  [STORAGE_KEYS.WORKSPACE_LAYOUT]:     'persisted',
  [STORAGE_KEYS.FOCUS_LAYOUT]:         'persisted',
}
