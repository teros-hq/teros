/**
 * Read-only list of channels whose userId is missing, null, or blank.
 *
 * Does not update or delete. Prints JSON to stdout.
 *
 *   MONGODB_URI=mongodb://localhost:27017 MONGODB_DB=teros node scripts/list-channels-without-user.mjs
 *
 * Exit 2 when the database cannot be reached. Exit 0 after a report.
 */

import { MongoClient } from 'mongodb'

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017'
const dbName = process.env.MONGODB_DB || process.env.MONGODB_DATABASE || 'teros'
const SAMPLE = 20

const missingUser = {
  $or: [
    { userId: { $exists: false } },
    { userId: null },
    { userId: { $type: 'string', $regex: '^\\s*$' } },
  ],
}

const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 })
try {
  await client.connect()
  const db = client.db(dbName)
  const names = new Set((await db.listCollections().toArray()).map((col) => col.name))
  if (!names.has('channels')) {
    process.stdout.write(JSON.stringify({
      uri: uri.replace(/\/\/[^@/]+@/, '//'),
      db: dbName,
      readOnly: true,
      collection: 'channels',
      absent: true,
      count: 0,
      sample: [],
    }, null, 2) + '\n')
  } else {
    const col = db.collection('channels')
    const count = await col.countDocuments(missingUser)
    const total = await col.countDocuments({})
    const rows = await col
      .find(missingUser, { projection: { channelId: 1, agentId: 1, workspaceId: 1, userId: 1, name: 1, _id: 0 } })
      .limit(SAMPLE)
      .toArray()
    process.stdout.write(JSON.stringify({
      uri: uri.replace(/\/\/[^@/]+@/, '//'),
      db: dbName,
      readOnly: true,
      collection: 'channels',
      total,
      count,
      sample: rows.map((doc) => ({
        channelId: doc.channelId ?? null,
        agentId: doc.agentId ?? null,
        workspaceId: doc.workspaceId ?? null,
        name: doc.name ?? doc.metadata?.name ?? null,
        userId: doc.userId ?? null,
      })),
    }, null, 2) + '\n')
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(2)
} finally {
  await client.close().catch(() => {})
}
