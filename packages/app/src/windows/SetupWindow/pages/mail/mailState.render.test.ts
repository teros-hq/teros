import type { Requirement } from '@teros/shared'
import { describe, expect, it } from 'vitest'
import { failureHint, readableFailure, initialMode, keyIsSet, mailBadge } from './mailState'

const item = (state: Requirement['state'], fields: Requirement['fields'] = []) => ({ state, fields }) as Requirement

describe('mail state', () => {
  it('maps the requirement state to the design words', () => {
    expect(mailBadge(item('ready')).key).toBe('active')
    expect(mailBadge(item('broken')).key).toBe('broken')
    expect(mailBadge(item('missing')).key).toBe('off')
    expect(mailBadge(undefined).key).toBe('off')
  })

  it('picks the test mode only for the Resend test sender', () => {
    expect(initialMode('onboarding@resend.dev')).toBe('test')
    expect(initialMode('teros@acme.com')).toBe('domain')
    expect(initialMode('')).toBe('domain')
  })

  it('knows whether the key is already saved', () => {
    expect(keyIsSet(item('ready', [{ key: 'resendApiKey', isSet: true }] as any))).toBe(true)
    expect(keyIsSet(item('missing'))).toBe(false)
  })

  it('tells a bad key from a bad domain', () => {
    expect(failureHint('Resend answered HTTP 401: API key is invalid')).toBe('badKey')
    expect(failureHint('Resend answered HTTP 403: The acme.com domain is not verified')).toBe('domain')
    expect(failureHint('fetch failed')).toBe('other')
  })

  it('keeps the readable part of a Resend error', () => {
    expect(readableFailure('Resend answered HTTP 401: {"statusCode":401,"message":"API key is invalid"}')).toBe('API key is invalid (HTTP 401)')
    expect(readableFailure('fetch failed')).toBe('fetch failed')
  })
})
