/**
 * UTT-AC-14 (docs/specs/tasks/20261126_unified-task-tree.md, UTT-REQ-13): the
 * board apps are gone, but a conversation stored before that still holds their
 * tool calls. Such a call, as the history replays it (mcaId of the removed app,
 * the stored output), still renders its card through the registry.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { Text } from 'tamagui';
import { renderWithTamagui } from '../../../test/renderWithTamagui';

vi.mock('../../chat/bubbles/MarkdownContent', () => ({
  MarkdownContent: ({ text }: { text: string }) => <Text>{text}</Text>,
}));

// Imported AFTER the mock is registered; i18n initialised so the card's header resolves.
await import('../../../i18n');
const { McaRegistry } = await import('../McaRegistry');
const { BoardToolCallRenderer } = await import('./BoardRenderer');

afterAll(() => {
  McaRegistry.clear();
});

describe('UTT-REQ-13 — tool calls of the removed board apps', () => {
  it('[UTT-AC-14] a stored board-manager create-task call renders its card', () => {
    // registerMcas.ts (whose imports need the app shell) keeps both removed apps
    // on the board renderer; register them here the way it does.
    const registerSource = readFileSync(resolve(__dirname, '../registerMcas.ts'), 'utf8');
    for (const mcaId of ['mca.teros.board-manager', 'mca.teros.board-runner']) {
      expect(registerSource).toMatch(new RegExp(`mcaId: '${mcaId.replace(/\./g, '\\.')}',[\\s\\S]{0,120}ToolCallRenderer: BoardToolCallRenderer`));
      McaRegistry.register({ mcaId, name: mcaId, toolNames: [], ToolCallRenderer: BoardToolCallRenderer });
    }
    const Renderer = McaRegistry.getToolCallRendererByMcpId('mca.teros.board-manager');

    const stored = {
      task: {
        taskId: 'task_hist_1',
        title: 'Write the launch post',
        columnSlug: 'todo',
        columnName: 'To Do',
        archived: false,
      },
    };
    const { getByText } = renderWithTamagui(
      <Renderer
        toolCallId="tc_hist_1"
        toolName="create-task"
        status="completed"
        input={{ title: 'Write the launch post' }}
        output={JSON.stringify(stored)}
      />,
    );

    // The header and the card of the created task.
    expect(getByText('Created task Write the launch post')).toBeTruthy();
    expect(getByText('Write the launch post')).toBeTruthy();
  });
});
