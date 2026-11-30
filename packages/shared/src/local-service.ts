export type LocalServiceArch = 'amd64' | 'arm64';

export type LocalServicePhase = 'absent' | 'installing' | 'ready' | 'stopped' | 'failed' | 'removing';

export type LocalServiceStepId = 'image' | 'files' | 'start' | 'test';

export type LocalServiceStepState = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

export type LocalServiceProblemCode =
  | 'no_disk'
  | 'no_memory'
  | 'network'
  | 'pull_failed'
  | 'start_failed'
  | 'test_failed'
  | 'unsupported_arch'
  | 'cancelled'
  | 'agent_unreachable'
  | 'checksum'
  | 'busy';

export interface LocalServiceProblem {
  code: LocalServiceProblemCode;
  step?: LocalServiceStepId;
  params?: Record<string, string>;
}

export interface LocalServiceStep {
  id: LocalServiceStepId;
  state: LocalServiceStepState;
  doneBytes?: number;
  totalBytes?: number;
}

export interface LocalServiceVariantOffer {
  id: string;
  downloadBytes: number;
  diskBytes: number;
  memoryBytes: number;
  secondsPerNote?: number;
  recommended: boolean;
  problem?: LocalServiceProblem;
}

export interface LocalServiceHost {
  arch: string;
  supported: boolean;
  cpus: number;
  memoryTotalBytes: number;
  memoryAvailableBytes: number;
  diskFreeBytes: number;
}

export interface LocalServiceStatus {
  id: string;
  phase: LocalServicePhase;
  variant?: string;
  steps: LocalServiceStep[];
  problem?: LocalServiceProblem;
  diskBytes?: number;
  memoryBytes?: number;
  baseUrl?: string;
  startedAt?: string;
  updatedAt?: string;
}

export interface LocalServiceOffer {
  id: string;
  host?: LocalServiceHost;
  variants: LocalServiceVariantOffer[];
  defaultVariant?: string;
  problem?: LocalServiceProblem;
}

export interface LocalServiceView {
  offer: LocalServiceOffer;
  status: LocalServiceStatus;
  active: boolean;
}

export const LOCAL_SERVICE_STEPS: readonly LocalServiceStepId[] = ['image', 'files', 'start', 'test'];

export function emptyLocalServiceStatus(id: string, phase: LocalServicePhase = 'absent'): LocalServiceStatus {
  return { id, phase, steps: LOCAL_SERVICE_STEPS.map((step) => ({ id: step, state: 'pending' })) };
}

export function stepPercent(step: Pick<LocalServiceStep, 'doneBytes' | 'totalBytes'>): number | null {
  if (!step.totalBytes || step.totalBytes <= 0) return null;
  const done = Math.max(0, Math.min(step.doneBytes ?? 0, step.totalBytes));
  return Math.floor((done / step.totalBytes) * 100);
}

export function isLocalServiceBusy(status: Pick<LocalServiceStatus, 'phase'>): boolean {
  return status.phase === 'installing' || status.phase === 'removing';
}

export function formatSize(bytes: number | undefined | null): string {
  const b = Math.max(0, Number(bytes) || 0);
  if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
  if (b >= 1e6) return `${Math.round(b / 1e6)} MB`;
  if (b >= 1e3) return `${Math.round(b / 1e3)} KB`;
  return `${b} B`;
}
