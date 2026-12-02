/**
 * Unit test — decision logic of the lazy OAuth refresh in /secrets/user (TER-388).
 *
 * Covers the pure helpers that decide WHEN to refresh the access_token before
 * serving it to the container. The complete flow (calling mcaOAuth.refreshToken +
 * re-reading credentials) is validated in the smoke against real Gmail.
 */

import { describe, expect, it } from 'bun:test'
import { parseExpiryToMs, shouldRefreshOAuthToken } from '../../src/routes/mca-callback-routes'

const NOW = Date.now()
const ONE_HOUR = 60 * 60 * 1000

describe('parseExpiryToMs', () => {
  it('parsea ISO string (formato que persiste el backend)', () => {
    const iso = new Date(NOW).toISOString()
    expect(parseExpiryToMs(iso)).toBe(NOW)
  })

  it('parsea epoch ms numérico (legacy)', () => {
    expect(parseExpiryToMs(NOW)).toBe(NOW)
    expect(parseExpiryToMs(String(NOW))).toBe(NOW)
  })

  it('devuelve null para valores no parseables', () => {
    expect(parseExpiryToMs(undefined)).toBeNull()
    expect(parseExpiryToMs(null)).toBeNull()
    expect(parseExpiryToMs('')).toBeNull()
    expect(parseExpiryToMs('not-a-date')).toBeNull()
  })

  it('NO confunde un epoch en segundos con ISO (regresión del parseInt buggy)', () => {
    // The old bug made parseInt("2026-06-01T...") = 2026. Here the ISO is parsed
    // correctly to epoch ms, not to 2026.
    const result = parseExpiryToMs('2026-06-01T10:00:00.000Z')
    expect(result).toBe(Date.parse('2026-06-01T10:00:00.000Z'))
    expect(result).toBeGreaterThan(1e12)
  })
})

describe('shouldRefreshOAuthToken', () => {
  it('refresca cuando el token está vencido y hay refresh_token', () => {
    expect(
      shouldRefreshOAuthToken({
        REFRESH_TOKEN: 'rt',
        EXPIRY_DATE: new Date(NOW - ONE_HOUR).toISOString(),
      }),
    ).toBe(true)
  })

  it('refresca cuando expira dentro del margen de 5 min', () => {
    expect(
      shouldRefreshOAuthToken({
        REFRESH_TOKEN: 'rt',
        EXPIRY_DATE: new Date(NOW + 2 * 60 * 1000).toISOString(),
      }),
    ).toBe(true)
  })

  it('NO refresca cuando el token sigue fresco (>5 min)', () => {
    expect(
      shouldRefreshOAuthToken({
        REFRESH_TOKEN: 'rt',
        EXPIRY_DATE: new Date(NOW + ONE_HOUR).toISOString(),
      }),
    ).toBe(false)
  })

  it('NO refresca sin refresh_token (no es nuestro para refrescar)', () => {
    expect(
      shouldRefreshOAuthToken({ EXPIRY_DATE: new Date(NOW - ONE_HOUR).toISOString() }),
    ).toBe(false)
  })

  it('NO refresca sin EXPIRY_DATE (no-OAuth o expiry desconocido)', () => {
    expect(shouldRefreshOAuthToken({ REFRESH_TOKEN: 'rt' })).toBe(false)
    expect(shouldRefreshOAuthToken({ API_KEY: 'k' })).toBe(false)
  })
})
