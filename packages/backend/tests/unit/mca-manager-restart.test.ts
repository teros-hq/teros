/**
 * Unit — computeNextRestartCount (TER-559).
 *
 * The bug: for container MCAs, restartCount never went up (there is no watchdog to
 * increment it, unlike stdio) → the `restartCount >= maxRestarts` guard
 * in getOrSpawn never tripped → a broken MCA was re-spawned on every turn (infinite
 * loop; the memory hook triggered it). This helper makes a retry of an
 * MCA in 'error' count as a restart (+1), so the guard converges.
 */

import { describe, expect, it } from 'bun:test'
import { computeNextRestartCount } from '../../src/services/mca-manager.types'

describe('computeNextRestartCount (TER-559)', () => {
  it('un MCA en error incrementa el contador (+1) → el guard maxRestarts puede saltar', () => {
    expect(computeNextRestartCount({ status: 'error', restartCount: 0 })).toBe(1)
    expect(computeNextRestartCount({ status: 'error', restartCount: 1 })).toBe(2)
    expect(computeNextRestartCount({ status: 'error', restartCount: 2 })).toBe(3)
  })

  it('un MCA que NO está en error mantiene el contador (standby/starting/ready no son reintentos)', () => {
    expect(computeNextRestartCount({ status: 'standby', restartCount: 0 })).toBe(0)
    expect(computeNextRestartCount({ status: 'starting', restartCount: 2 })).toBe(2)
    expect(computeNextRestartCount({ status: 'ready', restartCount: 1 })).toBe(1)
  })

  it('sin entry previa (primer spawn) → 0', () => {
    expect(computeNextRestartCount(undefined)).toBe(0)
  })

  it('restartCount ausente → tratado como 0', () => {
    // biome-ignore lint/suspicious/noExplicitAny: optional restartCount at the edge
    expect(computeNextRestartCount({ status: 'error' } as any)).toBe(1)
    // biome-ignore lint/suspicious/noExplicitAny: same
    expect(computeNextRestartCount({ status: 'standby' } as any)).toBe(0)
  })

  it('CONVERGENCIA: error→error→… alcanza maxRestarts en exactamente maxRestarts pasos (no bucle)', () => {
    // Simulates the getOrSpawn cycle: each failure leaves the MCA in 'error' with the
    // new count. While count < maxRestarts the guard does NOT trip and getOrSpawn
    // would retry. Without the +1 (the bug), count would stay at 0 → infinite loop.
    const maxRestarts = 3
    let count = 0
    let steps = 0
    while (count < maxRestarts) {
      count = computeNextRestartCount({ status: 'error', restartCount: count })
      steps++
      if (steps > 100) throw new Error('no converge: bucle infinito (regresión TER-559)')
    }
    expect(count).toBe(maxRestarts) // llegó al tope → el guard saltará
    expect(steps).toBe(maxRestarts) // en exactamente maxRestarts pasos
  })
})
