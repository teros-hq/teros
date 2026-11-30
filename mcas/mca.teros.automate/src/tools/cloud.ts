import type { ToolContext } from '@teros/mca-sdk';
import type { AutomateTool } from './_shared';

export async function scheduleWarning(_context: ToolContext, _cron: string): Promise<string | undefined> {
  return undefined;
}

export const executionsSkipNote = 'Rows with skipped:true never ran: a guard refused them.';

export function skipReason(_error?: string): string | undefined {
  return undefined;
}

export const cloudTools: Array<[string, AutomateTool]> = [];
