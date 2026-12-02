import { PROVIDER_RETENTION, resolveRetention } from '@teros/shared'
import { describe, expect, it } from 'vitest'
import enUS from '../../i18n/locales/en-US.json'
import esES from '../../i18n/locales/es-ES.json'
import koKR from '../../i18n/locales/ko-KR.json'

const LOCALES = { 'en-US': enUS, 'es-ES': esES, 'ko-KR': koKR } as Record<string, Record<string, any>>

function lookup(tree: Record<string, any>, key: string): unknown {
  return key.split('.').reduce<any>((node, part) => (node == null ? undefined : node[part]), tree)
}

const infos = [...Object.values(PROVIDER_RETENTION), resolveRetention('some-unknown-provider')]
const keys = [
  ...new Set([
    'dataRetention.tier.unknown.label',
    'dataRetention.modal.title',
    'dataRetention.modal.cancel',
    'dataRetention.modal.confirm',
    'dataRetention.modal.verifiedAt',
    ...infos.map((i) => `dataRetention.tier.${i.tier}.label`),
    ...infos.map((i) => `dataRetention.notice.${i.noticeSlug}`),
  ]),
]

describe('data retention strings', () => {
  for (const [locale, tree] of Object.entries(LOCALES)) {
    it(`every key the provider badge, notice and modal use exists in ${locale}`, () => {
      const missing = keys.filter((k) => typeof lookup(tree, k) !== 'string')
      expect(missing).toEqual([])
    })
  }
})
