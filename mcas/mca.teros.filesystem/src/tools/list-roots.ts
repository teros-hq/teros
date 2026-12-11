import type { ToolConfig } from '@teros/mca-sdk';
import { wrap } from '../lib/structured';

/** @spec TCR-REQ-17 */
export const listRoots: ToolConfig = {
  description:
    'List the workspace roots this MCA can access. The root is always `/workspace` (the workspace volume). Useful for auditing scope when a path is rejected by the sandbox.',
  parameters: { type: 'object', properties: {} },
  annotations: { version: '1.0.0', stability: 'stable', readOnlyHint: true },
  handler: async (_args, ctx) => {
    const rootPath = '/workspace';

    let exists = false;
    let type: 'directory' | 'file' | 'missing' = 'missing';
    try {
      // Stat the volume root (internal path '/').
      const statResult = await ctx.volume.stat('/');
      if (statResult) {
        exists = true;
        type = statResult.isDirectory ? 'directory' : 'file';
      }
    } catch {
      // volume not accessible
    }

    return wrap({
      count: 1,
      roots: [{ path: rootPath, exists, type }],
    });
  },
};
