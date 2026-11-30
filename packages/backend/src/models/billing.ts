import type { Db } from 'mongodb'

export async function createDefaultSubscription(_db: Db, _userId: string, _opts?: { atSignup: true }): Promise<null> {
  return null
}
