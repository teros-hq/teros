/**
 * Every websocket auth method accepts and rejects the same inputs after the
 * method switch becomes a registry. The table is the behavior of the switch.
 *
 * @spec AUTHREG-REQ-1
 * @spec AUTHREG-REQ-2
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { AuthHandler } from '../../src/handlers/auth-handler'
import { _resetDevAutologinForTests } from '../../src/auth/dev-autologin'
import { clearGitHubAuth, initGitHubAuth } from '../../src/auth/github-auth'
import { clearGoogleAuth, initGoogleAuth } from '../../src/auth/google-auth'
import { clearMicrosoftAuth, initMicrosoftAuth } from '../../src/auth/microsoft-auth'
import { hashApiToken } from '../../src/auth/api-tokens'

const user = {
  userId: 'user_1',
  profile: { displayName: 'Ada', email: 'ada@example.com' },
  status: 'active',
  role: 'user',
  emailVerified: true,
}
const session = { token: 'sess_1', session: { expiresAt: new Date('2030-01-01T00:00:00.000Z') } }

function memDb(lookup: (name: string, query: Record<string, unknown>) => unknown) {
  return {
    collection(name: string) {
      return {
        findOne: async (query: Record<string, unknown>) => lookup(name, query),
        insertOne: async () => ({}),
        updateOne: async () => ({}),
        createIndex: async () => 'ok',
      }
    },
  }
}

function handlerWith(auth: Record<string, unknown>, db?: unknown) {
  const handler = new AuthHandler({} as never, db as never)
  Object.assign(handler, { authService: auth })
  const install = (handler as AuthHandler & { installAuthMethods?: () => void }).installAuthMethods
  install?.call(handler)
  return { handler, auth }
}

const oauthConfig = { clientId: 'id', clientSecret: 'secret', redirectUri: 'http://localhost/cb' }

afterEach(() => {
  _resetDevAutologinForTests()
  clearGoogleAuth()
  clearMicrosoftAuth()
  clearGitHubAuth()
})

describe('auth methods accept and reject the same inputs', () => {
  it('[AUTHREG-AC-1] credentials', async () => {
    const loginWithPassword = mock(async () => ({ success: true, user, session }))
    const { handler } = handlerWith({ loginWithPassword })
    const ok = await handler.authenticate(
      { type: 'auth', method: 'credentials', email: 'ada@example.com', password: 'secret' } as never,
      { ipAddress: '127.0.0.1', userAgent: 'test' },
    )
    expect(ok.success).toBe(true)
    expect(ok.sessionToken).toBe('sess_1')
    expect(loginWithPassword).toHaveBeenCalledWith({
      email: 'ada@example.com',
      password: 'secret',
      userAgent: 'test',
      ipAddress: '127.0.0.1',
    })

    loginWithPassword.mockResolvedValueOnce({ success: false, error: 'Wrong password', errorCode: 'invalid_credentials' })
    const bad = await handler.authenticate(
      { type: 'auth', method: 'credentials', email: 'ada@example.com', password: 'nope' } as never,
    )
    expect(bad).toMatchObject({ success: false, error: 'Wrong password', errorCode: 'invalid_credentials' })
  })

  it('[AUTHREG-AC-1] token', async () => {
    const validateSession = mock(async () => ({ success: true, user, session, impersonationMeta: undefined }))
    const { handler } = handlerWith({ validateSession })
    const ok = await handler.authenticate({ type: 'auth', method: 'token', sessionToken: 'sess_1' } as never)
    expect(ok.success).toBe(true)
    expect(ok.sessionToken).toBe('sess_1')
    expect(validateSession).toHaveBeenCalledWith('sess_1')

    validateSession.mockResolvedValueOnce({ success: false, error: 'expired', errorCode: 'session_expired' })
    const bad = await handler.authenticate({ type: 'auth', method: 'token', sessionToken: 'old' } as never)
    expect(bad).toMatchObject({ success: false, error: 'expired', errorCode: 'session_expired' })
  })

  it('[AUTHREG-AC-1] dev', async () => {
    _resetDevAutologinForTests({ enabled: true, userEmail: 'ada@example.com' })
    const loginAsDevUser = mock(async () => ({ success: true, user, session }))
    const { handler } = handlerWith({ loginAsDevUser })
    const ok = await handler.authenticate({ type: 'auth', method: 'dev' } as never, { devAutologin: true, ipAddress: '127.0.0.1' })
    expect(ok.success).toBe(true)
    expect(loginAsDevUser).toHaveBeenCalledTimes(1)

    const hidden = await handler.authenticate({ type: 'auth', method: 'dev' } as never, { ipAddress: '127.0.0.1' })
    expect(hidden).toEqual({ success: false, error: 'Unknown auth method: dev' })
    expect(loginAsDevUser).toHaveBeenCalledTimes(1)

    _resetDevAutologinForTests({ enabled: false, userEmail: '' })
    const off = await handler.authenticate({ type: 'auth', method: 'dev' } as never, { devAutologin: true })
    expect(off).toEqual({ success: false, error: 'Unknown auth method: dev' })
  })

  it('[AUTHREG-AC-1] api_token', async () => {
    const noDb = handlerWith({})
    const unavailable = await noDb.handler.authenticate({ type: 'auth', method: 'api_token', apiToken: 'tak_x' } as never)
    expect(unavailable).toEqual({ success: false, error: 'API token auth not available (no DB)' })

    const raw = 'tak_known'
    const db = memDb((name, query) => {
      if (name === 'api_tokens' && query.tokenHash === hashApiToken(raw)) {
        return { tokenHash: query.tokenHash, userId: 'user_1', expiresAt: '2099-01-01T00:00:00.000Z' }
      }
      if (name === 'users') return { userId: 'user_1', status: 'active', ...user }
      return null
    })
    const { handler } = handlerWith({}, db)
    const missing = await handler.authenticate({ type: 'auth', method: 'api_token', apiToken: '' } as never)
    expect(missing).toEqual({ success: false, error: 'Invalid API token' })
    const ok = await handler.authenticate({ type: 'auth', method: 'api_token', apiToken: raw } as never)
    expect(ok.success).toBe(true)
    expect(ok.userId).toBe('user_1')
  })

  it('[AUTHREG-AC-1] register', async () => {
    const register = mock(async () => ({ success: true, user, session }))
    const { handler } = handlerWith({ register })
    const ok = await handler.authenticate(
      { type: 'auth', method: 'register', email: 'ada@example.com', password: 'secret', displayName: 'Ada' } as never,
      { ipAddress: '10.0.0.1' },
    )
    expect(ok.success).toBe(true)
    expect(register).toHaveBeenCalledWith({
      email: 'ada@example.com',
      password: 'secret',
      displayName: 'Ada',
      userAgent: undefined,
      ipAddress: '10.0.0.1',
    })
    register.mockResolvedValueOnce({ success: false, error: 'Email taken', errorCode: 'email_taken' })
    const bad = await handler.authenticate(
      { type: 'auth', method: 'register', email: 'ada@example.com', password: 'secret', displayName: 'Ada' } as never,
    )
    expect(bad).toMatchObject({ success: false, error: 'Email taken', errorCode: 'email_taken' })
  })

  it('[AUTHREG-AC-1] google_init, microsoft_init, github_init', async () => {
    const { handler } = handlerWith({})
    expect(await handler.authenticate({ type: 'auth', method: 'google_init' } as never)).toEqual({
      success: false,
      error: 'Google authentication not configured',
    })
    expect(await handler.authenticate({ type: 'auth', method: 'microsoft_init' } as never)).toEqual({
      success: false,
      error: 'Microsoft authentication not configured',
    })
    expect(await handler.authenticate({ type: 'auth', method: 'github_init' } as never)).toEqual({
      success: false,
      error: 'GitHub authentication not configured',
    })

    const db = memDb(() => null)
    initGoogleAuth(db as never, oauthConfig)
    initMicrosoftAuth(db as never, { ...oauthConfig, tenant: 'common' })
    initGitHubAuth(db as never, oauthConfig)
    const google = await handler.authenticate({ type: 'auth', method: 'google_init' } as never)
    const microsoft = await handler.authenticate({ type: 'auth', method: 'microsoft_init' } as never)
    const github = await handler.authenticate({ type: 'auth', method: 'github_init' } as never)
    expect(google.success).toBe(true)
    expect(google.url).toContain('accounts.google.com')
    expect(typeof google.state).toBe('string')
    expect(microsoft.success).toBe(true)
    expect(microsoft.url).toContain('login.microsoftonline.com')
    expect(github.success).toBe(true)
    expect(github.url).toContain('github.com/login/oauth/authorize')
  })

  it('[AUTHREG-AC-1] verify_email and resend_email_verification', async () => {
    const completeEmailVerification = mock(async () => ({ success: true, user, session }))
    const resendEmailVerification = mock(async () => ({
      error: 'Code sent',
      errorCode: 'email_verification_sent',
      emailVerification: { challengeToken: 'ch', email: 'ada@example.com' },
    }))
    const { handler } = handlerWith({ completeEmailVerification, resendEmailVerification })
    const missing = await handler.authenticate({ type: 'auth', method: 'verify_email', challengeToken: 'ch', code: 12 } as never)
    expect(missing).toEqual({ success: false, error: 'Missing verification code', errorCode: 'email_verification_invalid' })
    expect(completeEmailVerification).not.toHaveBeenCalled()
    const ok = await handler.authenticate({ type: 'auth', method: 'verify_email', challengeToken: 'ch', code: '123456' } as never)
    expect(ok.success).toBe(true)
    expect(completeEmailVerification).toHaveBeenCalledWith('ch', '123456')

    const resendMissing = await handler.authenticate({ type: 'auth', method: 'resend_email_verification', challengeToken: 1 } as never)
    expect(resendMissing).toEqual({ success: false, error: 'Missing challenge', errorCode: 'email_verification_invalid' })
    expect(resendEmailVerification).not.toHaveBeenCalled()
    const resent = await handler.authenticate({ type: 'auth', method: 'resend_email_verification', challengeToken: 'ch' } as never)
    expect(resent).toMatchObject({ success: false, error: 'Code sent', errorCode: 'email_verification_sent' })
  })

  it('[AUTHREG-AC-1] forgot_password, reset_password, verify_password_reset, resend_password_reset', async () => {
    const requestPasswordReset = mock(async () => ({
      error: 'If the account exists, a code was sent',
      errorCode: 'password_reset_sent',
      passwordReset: { challengeToken: 'ch', email: 'ada@example.com' },
    }))
    const completePasswordReset = mock(async () => ({ success: true, user, session }))
    const verifyPasswordResetCode = mock(async () => ({
      error: 'Code ok',
      errorCode: 'password_reset_code_ok',
      passwordReset: { challengeToken: 'ch', email: 'ada@example.com', codeVerified: true },
    }))
    const resendPasswordReset = mock(async () => ({
      error: 'Code sent',
      errorCode: 'password_reset_sent',
      passwordReset: { challengeToken: 'ch', email: 'ada@example.com' },
    }))
    const { handler } = handlerWith({ requestPasswordReset, completePasswordReset, verifyPasswordResetCode, resendPasswordReset })

    const badEmail = await handler.authenticate({ type: 'auth', method: 'forgot_password', email: 'not-an-email' } as never)
    expect(badEmail).toEqual({ success: false, error: 'Valid email required', errorCode: 'password_reset_invalid' })
    expect(requestPasswordReset).not.toHaveBeenCalled()
    const asked = await handler.authenticate({ type: 'auth', method: 'forgot_password', email: 'ada@example.com' } as never)
    expect(asked).toMatchObject({ success: false, errorCode: 'password_reset_sent' })
    expect(requestPasswordReset).toHaveBeenCalledWith('ada@example.com', undefined)

    const badReset = await handler.authenticate({ type: 'auth', method: 'reset_password', challengeToken: 'ch', code: '123456' } as never)
    expect(badReset).toEqual({ success: false, error: 'Missing reset code or password', errorCode: 'password_reset_invalid' })
    expect(completePasswordReset).not.toHaveBeenCalled()
    const reset = await handler.authenticate({
      type: 'auth', method: 'reset_password', challengeToken: 'ch', code: '123456', newPassword: 'new-secret',
    } as never)
    expect(reset.success).toBe(true)
    expect(completePasswordReset).toHaveBeenCalledWith('ch', '123456', 'new-secret')

    const badCode = await handler.authenticate({ type: 'auth', method: 'verify_password_reset', challengeToken: 'ch', code: 1 } as never)
    expect(badCode).toEqual({ success: false, error: 'Missing reset code', errorCode: 'password_reset_invalid' })
    expect(verifyPasswordResetCode).not.toHaveBeenCalled()
    const code = await handler.authenticate({ type: 'auth', method: 'verify_password_reset', challengeToken: 'ch', code: '123456' } as never)
    expect(code).toMatchObject({ success: false, errorCode: 'password_reset_code_ok' })

    const badResend = await handler.authenticate({ type: 'auth', method: 'resend_password_reset' } as never)
    expect(badResend).toEqual({ success: false, error: 'Missing challenge', errorCode: 'password_reset_invalid' })
    expect(resendPasswordReset).not.toHaveBeenCalled()
    const resent = await handler.authenticate({ type: 'auth', method: 'resend_password_reset', challengeToken: 'ch' } as never)
    expect(resent).toMatchObject({ success: false, errorCode: 'password_reset_sent' })
  })

  it('[AUTHREG-AC-1] mfa_challenge', async () => {
    const completeMFAChallenge = mock(async () => ({ success: false, error: 'Bad code', errorCode: 'mfa_invalid' }))
    const { handler } = handlerWith({ completeMFAChallenge })
    const bad = await handler.authenticate({ type: 'auth', method: 'mfa_challenge', challengeToken: 'ch', mfaCode: '000000' } as never)
    expect(bad).toMatchObject({ success: false, error: 'Bad code', errorCode: 'mfa_invalid' })
    expect(completeMFAChallenge).toHaveBeenCalledWith('ch', '000000')
    completeMFAChallenge.mockResolvedValueOnce({ success: true, user, session })
    const ok = await handler.authenticate({ type: 'auth', method: 'mfa_challenge', challengeToken: 'ch', mfaCode: '123456' } as never)
    expect(ok.success).toBe(true)
    expect(ok.sessionToken).toBe('sess_1')
  })

  it('[AUTHREG-AC-2] an unknown method is rejected and is not treated as credentials', async () => {
    const loginWithPassword = mock(async () => ({ success: true, user, session }))
    const { handler } = handlerWith({ loginWithPassword })
    for (const method of ['nope', '', 'cookie', 'password']) {
      const result = await handler.authenticate({ type: 'auth', method, email: 'ada@example.com', password: 'secret' } as never)
      expect(result).toEqual({ success: false, error: `Unknown auth method: ${method}` })
    }
    expect(loginWithPassword).not.toHaveBeenCalled()
  })
})
