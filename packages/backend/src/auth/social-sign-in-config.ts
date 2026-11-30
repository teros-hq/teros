import type { Db } from 'mongodb'
import type { SecretsManager } from '../secrets/secrets-manager'
import { clearGitHubAuth, initGitHubAuth } from './github-auth'
import { clearGoogleAuth, initGoogleAuth } from './google-auth'
import { clearMicrosoftAuth, initMicrosoftAuth } from './microsoft-auth'
import { disableSocialSignIn, enableSocialSignIn, type SocialSignInProvider } from './sign-in-methods'

export type { SocialSignInProvider }

export const SOCIAL_SIGN_IN_PROVIDERS: readonly SocialSignInProvider[] = ['google', 'microsoft', 'github']

export interface SocialSignInConfig {
  clientId: string
  clientSecret: string
  redirectUri?: string
  tenantId?: string
}

const LABEL: Record<SocialSignInProvider, string> = { google: 'Google', microsoft: 'Microsoft', github: 'GitHub' }

export function signInSettingName(provider: SocialSignInProvider): string {
  return `signin.${provider}`
}

function complete(value: any): SocialSignInConfig | null {
  return value?.clientId && value?.clientSecret ? (value as SocialSignInConfig) : null
}

export function socialSignInFromFile(secretsManager: Pick<SecretsManager, 'system'>, provider: SocialSignInProvider): SocialSignInConfig | null {
  return complete(secretsManager.system('oauth')?.[provider])
}

export function socialSignInConfig(
  secretsManager: Pick<SecretsManager, 'system'>,
  provider: SocialSignInProvider,
): SocialSignInConfig | null {
  return socialSignInFromFile(secretsManager, provider) ?? complete(secretsManager.system(signInSettingName(provider)))
}

export function applySocialSignIn(db: Db, secretsManager: Pick<SecretsManager, 'system'>, port: number | string): void {
  for (const provider of SOCIAL_SIGN_IN_PROVIDERS) {
    const cfg = socialSignInConfig(secretsManager, provider)
    if (!cfg) {
      if (provider === 'google') clearGoogleAuth()
      if (provider === 'microsoft') clearMicrosoftAuth()
      if (provider === 'github') clearGitHubAuth()
      disableSocialSignIn(provider)
      console.log(`${LABEL[provider]} OAuth: not configured`)
      continue
    }
    const redirectUri = cfg.redirectUri || `http://localhost:${port}/auth/${provider}/callback`
    if (provider === 'google') initGoogleAuth(db, { clientId: cfg.clientId, clientSecret: cfg.clientSecret, redirectUri })
    if (provider === 'microsoft') {
      initMicrosoftAuth(db, {
        clientId: cfg.clientId,
        clientSecret: cfg.clientSecret,
        redirectUri,
        tenant: cfg.tenantId || 'common',
      })
    }
    if (provider === 'github') initGitHubAuth(db, { clientId: cfg.clientId, clientSecret: cfg.clientSecret, redirectUri })
    enableSocialSignIn(provider)
    console.log(`${LABEL[provider]} OAuth initialized`)
  }
}
