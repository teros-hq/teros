/**
 * IStorageDriver
 *
 * Minimal contract for every storage driver.
 * Consumers depend on this interface, never on concrete implementations.
 */
export interface IStorageDriver {
  getItem(key: string): Promise<string | null>
  setItem(key: string, value: string): Promise<void>
  removeItem(key: string): Promise<void>
}
