/**
 * Read-only list of agents whose ownerId is missing, null, or blank.
 *
 * Does not update or delete. Prints JSON to stdout.
 *
 *   MONGODB_URI=mongodb://localhost:27017 MONGODB_DB=teros node scripts/list-agents-without-owner.mjs
 *
 * Exit 2 when the database cannot be reached. Exit 0 after a report.
 */

import { MongoClient } from 'mongodb'

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017'
const dbName = process.env.MONGODB_DB || process.env.MONGODB_DATABASE || 'teros'
const SAMPLE = 20

const missingOwner = {
  $or: [
    { ownerId: { $exists: false } },
    { ownerId: null },
    { ownerId: { $type: 'string', $regex: '^\\s*$' } },
  ],
}

const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 })
try {
  await client.connect()
  const db = client.db(dbName)
  const names = new Set((await db.listCollections().toArray()).map((col) => col.name))
  if (!names.has('agents')) {
    process.stdout.write(JSON.stringify({
      uri: uri.replace(/\/\/[^@/]+@/, '//'),
      db: dbName,
      readOnly: true,
      collection: 'agents',
      absent: true,
      count: 0,
      sample: [],
    }, null, 2) + '\n')
  } else {
    const col = db.collection('agents')
    const count = await col.countDocuments(missingOwner)
    const total = await col.countDocuments({})
    const rows = await col
      .find(missingOwner, { projection: { agentId: 1, name: 1, workspaceId: 1, ownerId: 1, _id: 0 } })
      .limit(SAMPLE)
      .toArray()
    process.stdout.write(JSON.stringify({
      uri: uri.replace(/\/\/[^@/]+@/, '//'),
      db: dbName,
      readOnly: true,
      collection: 'agents',
      total,
      count,
      sample: rows.map((doc) => ({
        agentId: doc.agentId ?? null,
        name: doc.name ?? null,
        workspaceId: doc.workspaceId ?? null,
        ownerId: doc.ownerId ?? null,
      })),
    }, null, 2) + '\n')
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(2)
} finally {
  await client.close().catch(() => {})
}
