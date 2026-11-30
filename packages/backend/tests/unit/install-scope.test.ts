import { describe, expect, it } from 'bun:test'
import {
  appContainerPrefix,
  installLabels,
  installName,
  networkNamespace,
  runtimeImageRef,
  scopedServiceName,
} from '../../src/services/install-scope'
import {
  TEROS_EGRESS_NETWORK,
  TEROS_INTERNAL_NETWORK,
  TEROS_WORKSPACE_NETWORK_PREFIX,
} from '../../src/services/mca-network-policy'

describe('install scope', () => {
  it('the pm2 deployments (no TEROS_INSTALL) keep every name and default of today', () => {
    expect(process.env.TEROS_INSTALL).toBeUndefined()
    expect(TEROS_INTERNAL_NETWORK).toBe('teros_teros-network')
    expect(TEROS_EGRESS_NETWORK).toBe('teros_egress')
    expect(TEROS_WORKSPACE_NETWORK_PREFIX).toBe('teros_ws_')
    const env = {}
    expect(installName(env)).toBeNull()
    expect(installLabels(env)).toEqual({})
    expect(appContainerPrefix(env)).toBe('')
    expect(scopedServiceName('teros-svc-whisper', env)).toBe('teros-svc-whisper')
    expect(runtimeImageRef('teros/mca-runtime-bash:latest', env)).toBe('teros/mca-runtime-bash:latest')
  })

  it('an install named teros keeps today\'s names and only adds its label', () => {
    const env = { TEROS_INSTALL: 'teros' }
    expect(networkNamespace(env)).toBe('teros')
    expect(installLabels(env)).toEqual({ 'ai.teros.install': 'teros' })
    expect(appContainerPrefix(env)).toBe('')
    expect(scopedServiceName('teros-svc-whisper', env)).toBe('teros-svc-whisper')
    expect(runtimeImageRef('teros/mca-runtime:latest', env)).toBe('teros/mca-runtime:latest')
  })

  it('an install with another name gets names of its own', () => {
    const env = { TEROS_INSTALL: 'teros-2' }
    expect(networkNamespace(env)).toBe('teros-2')
    expect(installLabels(env)).toEqual({ 'ai.teros.install': 'teros-2' })
    expect(appContainerPrefix(env)).toBe('teros-2-')
    expect(scopedServiceName('teros-svc-whisper', env)).toBe('teros-2-svc-whisper')
    expect(runtimeImageRef('teros/mca-runtime', env)).toBe('teros-2/mca-runtime')
    expect(runtimeImageRef('teros/mca-runtime-playwright:latest', env)).toBe('teros-2/mca-runtime-playwright:latest')
    expect(runtimeImageRef('ghcr.io/other/image:1', env)).toBe('ghcr.io/other/image:1')
  })

  it('refuses a name Docker could not use', () => {
    expect(() => installName({ TEROS_INSTALL: 'Teros 2' })).toThrow('not a valid install name')
  })
})
