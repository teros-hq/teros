/**
 * The names of the scopes Tasks windows show, by node id. Each window
 * publishes the name of its scope from the shared tree; the window
 * definition's synchronous `getTitle(props)` reads it, so what is built from
 * a window's props (a navbar anchor's label) carries the scope's name.
 * No dependencies: the definition module stays light.
 */
const names = new Map<string, string>()

/** @spec TASKW-REQ-14 */
export function publishScopeName(scopeId: string, name: string): void {
  names.set(scopeId, name)
}

/** The scope's name, once a Tasks window has read it from the tree. @spec TASKW-REQ-14 */
export function scopeName(scopeId: string): string | undefined {
  return names.get(scopeId)
}
