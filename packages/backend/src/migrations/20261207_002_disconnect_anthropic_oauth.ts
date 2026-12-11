import type { Db } from 'mongodb'
import { ANTHROPIC_OAUTH_REMOVED_MESSAGE, REMOVED_ANTHROPIC_OAUTH_TYPE } from '@teros/shared'
import type { Migration } from './types.js'

/**
 * Disconnect leftover Claude Pro/Max subscription providers (PCRED-REQ-5).
 *
 * The row stays so the app can show it as disconnected. The encrypted
 * credential material is deleted and is never decrypted again. Agents pinned
 * to the row keep the pin; resolution fails with the removal message instead
 * of falling through to another provider.
 *
 * Idempotent. `down` cannot restore deleted secrets.
 *
 * @spec PCRED-REQ-5
 */
const migration: Migration = {
  description:
    'Disconnect removed Claude subscription providers: delete stored credentials and mark the rows disabled.',

  async up(db: Db): Promise<void> {
    const now = new Date().toISOString()
    const result = await db.collection('user_providers').updateMany(
      { providerType: REMOVED_ANTHROPIC_OAUTH_TYPE },
      {
        $set: {
          status: 'disabled',
          isDefault: false,
          errorMessage: ANTHROPIC_OAUTH_REMOVED_MESSAGE,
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
      `[Migration] Disconnected ${result.modifiedCount} Claude subscription provider(s); credentials deleted`,
    )
  },
}

export default migration
