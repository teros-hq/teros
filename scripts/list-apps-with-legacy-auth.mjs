/**
 * Read-only list of apps whose `auth` field is still populated.
 *
 * Does not update or delete, and does not print secret values. Prints the
 * app id, MCA id, name, and the names of the keys inside `auth`.
 *
 *   MONGODB_URI=mongodb://localhost:27017 MONGODB_DB=teros node scripts/list-apps-with-legacy-auth.mjs
 *
 * Exit 2 when the database cannot be reached. Exit 0 after a report.
 */

import { MongoClient } from 'mongodb'

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017'
const dbName = process.env.MONGODB_DB || 'teros'
const SAMPLE = 50

function authKeys(auth) {
  if (!auth || typeof auth !== 'object' || Array.isArray(auth)) return []
  return Object.keys(auth).filter((key) => auth[key] !== undefined && auth[key] !== null && auth[key] !== '')
}

const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 })
try {
  await client.connect()
  const db = client.db(dbName)
  const apps = await db.collection('apps').find(
    { auth: { $exists: true, $ne: null } },
    { projection: { appId: 1, mcaId: 1, name: 1, ownerId: 1, scope: 1, auth: 1, _id: 0 } },
  ).toArray()
  const populated = apps
    .map((app) => ({ app, keys: authKeys(app.auth) }))
    .filter((row) => row.keys.length > 0)
  process.stdout.write(JSON.stringify({
    uri: uri.replace(/\/\/[^@/]+@/, '//'),
    db: dbName,
    readOnly: true,
    appsWithAuthField: apps.length,
    appsWithAuthPopulated: populated.length,
    sample: populated.slice(0, SAMPLE).map(({ app, keys }) => ({
      appId: app.appId ?? null,
      mcaId: app.mcaId ?? null,
      name: app.name ?? null,
      ownerId: app.ownerId ?? null,
      scope: app.scope ?? null,
      authKeys: keys,
    })),
  }, null, 2) + '\n')
} catch (err) {
  process.stderr.write(`list-apps-with-legacy-auth: database not reached (${err instanceof Error ? err.message : err})\n`)
  process.exitCode = 2
} finally {
  await client.close().catch(() => {})
}
