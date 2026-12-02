import type {
  LocalServiceView,
  MemoryActivateInput,
  MemoryActivateResult,
  MemoryPullJob,
  MemoryState,
  SetupStatus,
  SetupTestResult,
} from '@teros/shared'
import type { Transport } from './transport/types'

export type { SetupTestResult }

export interface CreatedAccount {
  userId: string
  email: string
  displayName: string
}

/** Community telemetry as Setup shows it. @spec TELEM-REQ-12 */
export interface TelemetryStatus {
  enabled: boolean
  /** What decided the state: a variable name, 'setup' or 'default'. */
  source: string
  /** A variable decides: the switch is read-only. */
  locked: boolean
  lastSentAt: string | null
  lastAccepted: boolean | null
  /** The report that would be sent now. */
  report: Record<string, unknown> | null
}

export class SetupApi {
  constructor(private readonly transport: Transport) {}

  status(): Promise<SetupStatus> {
    return this.transport.request<SetupStatus>('setup.status', undefined, { timeout: 30_000 })
  }

  test(id: string, values: Record<string, string>): Promise<SetupTestResult> {
    return this.transport.request<SetupTestResult>('setup.test', { id, values }, { timeout: 45_000 })
  }

  save(id: string, values: Record<string, string>): Promise<SetupStatus> {
    return this.transport.request<SetupStatus>('setup.save', { id, values }, { timeout: 30_000 })
  }

  createAccount(input: { displayName: string; email: string; password: string }): Promise<CreatedAccount> {
    return this.transport.request<CreatedAccount>('setup.create-account', input)
  }

  clear(id: string): Promise<SetupStatus> {
    return this.transport.request<SetupStatus>('setup.clear', { id }, { timeout: 30_000 })
  }

  telemetry(): Promise<TelemetryStatus> {
    return this.transport.request<TelemetryStatus>('setup.telemetry', undefined, { timeout: 30_000 })
  }

  setTelemetry(enabled: boolean): Promise<TelemetryStatus> {
    return this.transport.request<TelemetryStatus>('setup.telemetry-set', { enabled }, { timeout: 30_000 })
  }

  localStatus(id: string): Promise<LocalServiceView> {
    return this.transport.request<LocalServiceView>('setup.local-status', { id })
  }

  localInstall(id: string, variant: string): Promise<LocalServiceView> {
    return this.transport.request<LocalServiceView>('setup.local-install', { id, variant })
  }

  localCancel(id: string): Promise<LocalServiceView> {
    return this.transport.request<LocalServiceView>('setup.local-cancel', { id })
  }

  localRemove(id: string): Promise<{ freedBytes: number; status: SetupStatus }> {
    return this.transport.request<{ freedBytes: number; status: SetupStatus }>('setup.local-remove', { id })
  }

  memoryState(ollamaUrl?: string): Promise<MemoryState> {
    return this.transport.request<MemoryState>('setup.memory-state', { ollamaUrl }, { timeout: 30_000 })
  }

  memoryPull(ollamaUrl?: string, model?: string): Promise<MemoryPullJob> {
    return this.transport.request<MemoryPullJob>('setup.memory-pull', { ollamaUrl, model })
  }

  memoryPullCancel(): Promise<MemoryPullJob | null> {
    return this.transport.request<MemoryPullJob | null>('setup.memory-pull-cancel', {})
  }

  memoryActivate(input: MemoryActivateInput): Promise<MemoryActivateResult> {
    return this.transport.request<MemoryActivateResult>('setup.memory-activate', { ...input }, { timeout: 60_000 })
  }
}
