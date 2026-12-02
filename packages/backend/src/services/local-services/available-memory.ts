import { execFileSync } from 'child_process';
import { freemem } from 'os';

export function parseVmStat(text: string): number | null {
  const size = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  if (!size) return null;
  const pages = (label: string) => Number(new RegExp(`${label}:\\s+(\\d+)\\.`).exec(text)?.[1] ?? 0);
  const free = pages('Pages free') + pages('Pages inactive') + pages('Pages speculative') + pages('Pages purgeable');
  return free > 0 ? free * size : null;
}

export function availableMemoryBytes(platform: string = process.platform, run: () => string = vmStat): number {
  if (platform === 'darwin') {
    try {
      const bytes = parseVmStat(run());
      if (bytes) return bytes;
    } catch {}
  }
  return freemem();
}

function vmStat(): string {
  return execFileSync('vm_stat', { encoding: 'utf8', timeout: 2000 });
}
