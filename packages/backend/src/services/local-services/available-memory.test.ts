import { describe, expect, test } from 'bun:test';
import { availableMemoryBytes, parseVmStat } from './available-memory';

const SAMPLE = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                9672.
Pages active:                           1107705.
Pages inactive:                         1106636.
Pages speculative:                          388.
Pages purgeable:                            636.
`;

describe('available memory', () => {
  test('counts free, inactive, speculative and purgeable pages on macOS', () => {
    expect(parseVmStat(SAMPLE)).toBe((9672 + 1106636 + 388 + 636) * 16384);
  });

  test('uses vm_stat on darwin and os.freemem elsewhere', () => {
    expect(availableMemoryBytes('darwin', () => SAMPLE)).toBeGreaterThan(17e9);
    expect(availableMemoryBytes('linux', () => SAMPLE)).not.toBe(parseVmStat(SAMPLE));
  });

  test('falls back when vm_stat fails', () => {
    expect(availableMemoryBytes('darwin', () => { throw new Error('no vm_stat'); })).toBeGreaterThan(0);
  });
});
