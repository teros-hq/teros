/**
 * Read-only list of channels with no workspaceId, and how many messages
 * sit on them or themselves have no workspaceId.
 *
 * Does not update or delete. Prints JSON to stdout.
 *
 *   MONGODB_URI=mongodb://localhost:27017 MONGODB_DB=teros node scripts/list-channels-without-workspace.mjs
 *
 * Exit 2 when the database cannot be reached. Exit 0 after a report.
 */

import { MongoClient } from 'mongodb'

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017'
const dbName = process.env.MONGODB_DB || 'teros'
const SAMPLE = 20

const missingWorkspace = {
  $or: [{ workspaceId: { $exists: false } }, { workspaceId: null }, { workspaceId: '' }],
}

const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 })
try {
  await client.connect()
  const db = client.db(dbName)
  const channels = db.collection('channels')
  const messages = db.collection('channel_messages')
  const channelCount = await channels.countDocuments(missingWorkspace)
  const sample = await channels
    .find(missingWorkspace, { projection: { channelId: 1, userId: 1, agentId: 1, status: 1, createdAt: 1, name: 1 } })
    .limit(SAMPLE)
    .toArray()
  const idDocs = await channels.find(missingWorkspace, { projection: { channelId: 1, _id: 0 } }).toArray()
  const ids = idDocs.map((doc) => doc.channelId).filter((id) => typeof id === 'string')
  let messagesOnThoseChannels = 0
  for (let i = 0; i < ids.length; i += 500) {
    messagesOnThoseChannels += await messages.countDocuments({ channelId: { $in: ids.slice(i, i + 500) } })
  }
  const messagesWithoutWorkspace = await messages.countDocuments(missingWorkspace)
  process.stdout.write(JSON.stringify({
    uri: uri.replace(/\/\/[^@/]+@/, '//'),
    db: dbName,
    readOnly: true,
    channelsWithoutWorkspace: channelCount,
    sample: sample.map((doc) => ({
      channelId: doc.channelId ?? null,
      userId: doc.userId ?? null,
      agentId: doc.agentId ?? null,
      status: doc.status ?? null,
      createdAt: doc.createdAt ?? null,
    })),
    messagesOnThoseChannels,
    channelMessagesWithoutWorkspace: messagesWithoutWorkspace,
  }, null, 2) + '\n')
} catch (err) {
  process.stderr.write(`list-channels-without-workspace: database not reached (${err instanceof Error ? err.message : err})\n`)
  process.exitCode = 2
} finally {
  await client.close().catch(() => {})
}
