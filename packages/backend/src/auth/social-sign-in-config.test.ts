import { afterEach, describe, expect, test } from 'bun:test'
import { setInstallSettingsSource } from '../secrets/install-settings'
import { socialSignInConfig } from './social-sign-in-config'

afterEach(() => setInstallSettingsSource(null))

describe('social sign-in configuration source', () => {
  test('the saved setting is read through the secrets manager, like every other setting', () => {
    const asked: string[] = []
    const sm = {
      system: (name: string) => {
        asked.push(name)
        return name === 'signin.google' ? { clientId: 'id-1', clientSecret: 's-1' } : undefined
      },
    }
    expect(socialSignInConfig(sm as any, 'google')).toEqual({ clientId: 'id-1', clientSecret: 's-1' })
    expect(asked).toEqual(['oauth', 'signin.google'])
  })

  test('the oauth file still wins over a saved setting', () => {
    const sm = {
      system: (name: string) =>
        name === 'oauth'
          ? { github: { clientId: 'file-id', clientSecret: 'file-secret' } }
          : { clientId: 'saved-id', clientSecret: 'saved-secret' },
    }
    expect(socialSignInConfig(sm as any, 'github')?.clientId).toBe('file-id')
  })

  test('nothing configured gives no configuration', () => {
    expect(socialSignInConfig({ system: () => undefined } as any, 'microsoft')).toBeNull()
  })
})
