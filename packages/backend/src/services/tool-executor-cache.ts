export interface RefreshableExecutor {
  refresh(): Promise<void>;
}

interface Entry<E> {
  executor: E;
  agentId: string;
  createdAt: number;
}

export class ToolExecutorCache<E extends RefreshableExecutor> {
  private readonly entries = new Map<string, Entry<E>>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  private key(channelId: string, agentId: string): string {
    return `${channelId}:${agentId}`;
  }

  async fresh(channelId: string, agentId: string): Promise<E | null> {
    const key = this.key(channelId, agentId);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (this.now() - entry.createdAt >= this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    try {
      await entry.executor.refresh();
    } catch {
      this.entries.delete(key);
      return null;
    }
    return entry.executor;
  }

  set(channelId: string, agentId: string, executor: E): void {
    this.entries.set(this.key(channelId, agentId), { executor, agentId, createdAt: this.now() });
  }

  forAgent(agentId: string): Array<{ key: string; executor: E }> {
    return [...this.entries.entries()]
      .filter(([, entry]) => entry.agentId === agentId)
      .map(([key, entry]) => ({ key, executor: entry.executor }));
  }

  touch(key: string): void {
    const entry = this.entries.get(key);
    if (entry) entry.createdAt = this.now();
  }

  delete(key: string): void {
    this.entries.delete(key);
  }
}

export function actingAgentOf(
  message: { sender?: { type?: string; id?: string } | null } | null | undefined,
  channelAgentId: string,
): string {
  return message?.sender?.type === 'agent' && message.sender.id ? message.sender.id : channelAgentId;
}
