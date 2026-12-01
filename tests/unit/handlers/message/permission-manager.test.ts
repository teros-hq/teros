/**
 * Tests for PermissionManager
 */
import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { createPermissionManager } from '../../../../packages/backend/src/handlers/message/permission-manager';

describe('PermissionManager', () => {
  let broadcastMock: ReturnType<typeof mock>;
  let manager: ReturnType<typeof createPermissionManager>;

  const channelId = 'ch_test123';

  beforeEach(() => {
    broadcastMock = mock(() => {});
    manager = createPermissionManager({
      broadcastToChannel: broadcastMock,
    });
  });

  describe('createAskPermissionCallback', () => {
    it('should broadcast permission request to channel', async () => {
      const callback = manager.createAskPermissionCallback(channelId);

      const result = await callback('test_tool', 'app_123', { key: 'value' });

      // Should have broadcast the permission request.
      // NOTE: The handler also calls broadcastToChannel with a 'channel_status' message
      // (via notifyExternalActionChange), so there are 2 calls total, not 1.
      // We find the tool_permission_request call explicitly.
      const permCall = broadcastMock.mock.calls.find((c: any[]) => c[1]?.type === 'tool_permission_request');
      expect(permCall).toBeDefined();
      expect(permCall![0]).toBe(channelId);
      expect(permCall![1].type).toBe('tool_permission_request');
      expect(permCall![1].toolName).toBe('test_tool');
      expect(permCall![1].appId).toBe('app_123');
      expect(permCall![1].input).toEqual({ key: 'value' });
      expect(permCall![1].requestId).toMatch(/^perm_[0-9a-f-]+$/);
      expect(result).toEqual({ kind: 'requested', requestId: permCall![1].requestId });
      expect(manager.getPendingCount()).toBe(1);
    });

    it('resolves a grant or a deny once, then treats a repeat as idempotent', async () => {
      const callback = manager.createAskPermissionCallback(channelId);
      const first = await callback('tool_a', 'app_123', {});
      const second = await callback('tool_b', 'app_123', {});

      expect(await manager.handleResponse(first.requestId, true)).toEqual({ channelId, toolName: 'tool_a' });
      expect(await manager.handleResponse(second.requestId, false)).toEqual({ channelId, toolName: 'tool_b' });
      expect(manager.getPendingCount()).toBe(0);
      expect(await manager.handleResponse(first.requestId, false)).toEqual({ channelId: '', toolName: '', idempotent: true });
    });

    it('should auto-forbid when getToolCallContext returns null (no messageId to link)', async () => {
      const callback = manager.createAskPermissionCallback(
        channelId,
        'user_test',
        () => null, // simulates: tool call not tracked in streamState
      );

      const result = await callback('test_tool', 'app_123', {});
      expect(result).toBe('denied');

      // Should NOT have broadcast a permission request — denied immediately
      const permCall = broadcastMock.mock.calls.find((c: any[]) => c[1]?.type === 'tool_permission_request');
      expect(permCall).toBeUndefined();
    });

    it('should auto-forbid when getToolCallContext returns a context without messageId', async () => {
      const callback = manager.createAskPermissionCallback(
        channelId,
        'user_test',
        () => ({ toolCallId: 'call_abc123' }), // TER-267 case: toolCallId known, messageId missing
      );

      const result = await callback('test_tool', 'app_123', {});
      expect(result).toBe('denied');

      // Should NOT have broadcast a permission request — denied immediately
      const permCall = broadcastMock.mock.calls.find((c: any[]) => c[1]?.type === 'tool_permission_request');
      expect(permCall).toBeUndefined();
    });

    it('should allow permission request when getToolCallContext returns valid context', async () => {
      const callback = manager.createAskPermissionCallback(
        channelId,
        'user_test',
        () => ({ messageId: 'msg_123', toolCallId: 'call_abc123' }),
      );

      const result = await callback('test_tool', 'app_123', {});
      const permCall = broadcastMock.mock.calls.find((c: any[]) => c[1]?.type === 'tool_permission_request');
      expect(permCall).toBeDefined();
      expect(permCall![1].messageId).toBe('msg_123');
      expect(permCall![1].toolCallId).toBe('call_abc123');
      expect(result).toEqual({ kind: 'requested', requestId: permCall![1].requestId });
    });
  });

  describe('handleResponse', () => {
    it('should ignore unknown request IDs', () => {
      // Should not throw
      manager.handleResponse('unknown_request_id', true);
      expect(manager.getPendingCount()).toBe(0);
    });

    it('should remove request from pending after handling', async () => {
      const callback = manager.createAskPermissionCallback(channelId);

      const promise = callback('test_tool', 'app_123', {});
      expect(manager.getPendingCount()).toBe(1);

      const permCall = broadcastMock.mock.calls.find((c: any[]) => c[1]?.type === 'tool_permission_request');
      const requestId = permCall![1].requestId;
      manager.handleResponse(requestId, true);

      await promise;
      expect(manager.getPendingCount()).toBe(0);
    });
  });

  describe('clearAll', () => {
    it('drops every pending request so a late answer resolves nothing', async () => {
      const callback = manager.createAskPermissionCallback(channelId);
      const first = await callback('tool1', 'app_1', {});
      await callback('tool2', 'app_2', {});
      expect(manager.getPendingCount()).toBe(2);

      manager.clearAll();

      expect(manager.getPendingCount()).toBe(0);
      expect(await manager.handleResponse(first.requestId, true)).toBeNull();
    });
  });
});
