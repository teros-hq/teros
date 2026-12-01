/**
 * Session lifecycle types
 *
 * Contract that every store with session state must implement.
 * It guarantees the SessionManager can clear any store
 * without knowing its internal implementation.
 */

/**
 * Returns the store to its initial state (as if the app had just started).
 * It must clear both the in-memory state and any storage key
 * that the store has written.
 */
export interface Resettable {
  resetSession(): void | Promise<void>
}
