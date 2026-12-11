/**
 * Where this process's workspace volume lives.
 *
 * Spawn sets `MCA_WORKSPACE_PATH`: the host volume for stdio, the container
 * mount for HTTP. There is no `MCA_VOLUME_MOUNT_PATH` and no `/workspace`
 * guess. `MCA_FS_ROLE` is ignored. There is no admin role.
 */

import { requireWorkspacePath } from '@teros/mca-sdk';

/** @spec WPATH-REQ-1 */
export function resolveLocalRoot(): string {
  return requireWorkspacePath();
}
