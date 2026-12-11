import type { Db } from 'mongodb'
import { OPENAI_CODEX_OAUTH_REMOVED_MESSAGE, REMOVED_OPENAI_CODEX_OAUTH_TYPE } from '@teros/shared'
import type { Migration } from './types.js'

/**
 * Disconnect leftover ChatGPT Codex subscription providers (PCRED-REQ-7).
 *
 * The row stays so the app can show it as disconnected. The encrypted
 * credential material is deleted and is never decrypted again. Agents pinned
 * to the row keep the pin; resolution fails with the removal message instead
 * of falling through to another provider.
 *
 * Idempotent. `down` cannot restore deleted secrets.
 *
 * @spec PCRED-REQ-7
 */
const migration: Migration = {
  description:
    'Disconnect removed ChatGPT Codex subscription providers: delete stored credentials and mark the rows disabled.',

  async up(db: Db): Promise<void> {
    const now = new Date().toISOString()
    const result = await db.collection('user_providers').updateMany(
      { providerType: REMOVED_OPENAI_CODEX_OAUTH_TYPE },
      {
        $set: {
          status: 'disabled',
          isDefault: false,
          errorMessage: OPENAI_CODEX_OAUTH_REMOVED_MESSAGE,
          models: [],
          updatedAt: now,
        },
        $unset: {
          encryptedData: '',
          encryptionIv: '',
          encryptionTag: '',
          encryptionFormat: '',
        },
      },
    )
    console.log(
      `[Migration] Disconnected ${result.modifiedCount} ChatGPT Codex subscription provider(s); credentials deleted`,
    )
  },
}

export default migration
