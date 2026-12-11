/**
 * Workspace, session, user, and app ids for an MCA process.
 *
 * A missing id is an error. The SDK does not substitute another id or "unknown".
 * The process may still start: only the call that needs the id throws.
 */

/**
 * Workspace id for volume, share, and storage.
 * Names `MCA_WORKSPACE_ID` whether the value came from that env var (stdio)
 * or from the tool-call context (HTTP).
 *
 * @spec MCAWS-REQ-1
 */
export function requireWorkspaceId(value: string | undefined | null): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) {
    throw new Error(
      'MCA_WORKSPACE_ID is required for volume, share and storage calls. The SDK does not substitute a user id or "unknown".',
    );
  }
  return trimmed;
}

/**
 * A session, user, or app id. `name` is the env var or query field that was missing.
 *
 * @spec MCAWS-REQ-2
 */
/**
 * Directory this process treats as the workspace.
 * Spawn sets `MCA_WORKSPACE_PATH`: the host volume for stdio, the container
 * mount for HTTP. A missing value is an error on the call that needs it.
 * The SDK does not substitute `/workspace` or `MCA_CWD`.
 *
 * @spec WPATH-REQ-1
 */
export function requireWorkspacePath(): string {
  const trimmed = process.env.MCA_WORKSPACE_PATH?.trim() ?? '';
  if (!trimmed) {
    throw new Error(
      'MCA_WORKSPACE_PATH is required. Spawn sets it to this workspace volume. The SDK does not substitute /workspace or MCA_CWD.',
    );
  }
  return trimmed;
}

export function requireNonEmptyId(name: string, value: string | undefined | null): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) {
    throw new Error(`${name} is required. The SDK does not substitute another id or "unknown".`);
  }
  return trimmed;
}
