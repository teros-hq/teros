/**
 * Read-only list of rows whose ownerId is the string "system", or whose
 * ownerId is missing, in collections that store an owner.
 *
 * Does not update or delete. Prints JSON to stdout.
 *
 *   MONGODB_URI=mongodb://localhost:27017 MONGODB_DB=teros node scripts/list-system-owners.mjs
 *
 * Exit 2 when the database cannot be reached. Exit 0 after a report.
 */

import { MongoClient } from 'mongodb'

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017'
const dbName = process.env.MONGODB_DB || 'teros'
const SAMPLE = 20

const KNOWN = ['apps', 'agents', 'workspaces', 'volumes', 'burned_addresses']

const missingOwner = {
  $or: [{ ownerId: { $exists: false } }, { ownerId: null }, { ownerId: '' }],
}

function sampleId(doc) {
  return doc.appId || doc.agentId || doc.workspaceId || doc.volumeId || doc.address || String(doc._id)
}

async function reportCollection(db, name, always) {
  const col = db.collection(name)
  const systemCount = await col.countDocuments({ ownerId: 'system' })
  const withOwner = await col.countDocuments({ ownerId: { $exists: true, $nin: [null, ''] } })
  if (!always && systemCount === 0 && withOwner === 0) return null
  const missingCount = await col.countDocuments(missingOwner)
  const systemRows = await col
    .find({ ownerId: 'system' }, { projection: { appId: 1, agentId: 1, workspaceId: 1, volumeId: 1, address: 1, name: 1, mcaId: 1 } })
    .limit(SAMPLE)
    .toArray()
  const missingRows = await col
    .find(missingOwner, { projection: { appId: 1, agentId: 1, workspaceId: 1, volumeId: 1, address: 1, name: 1, mcaId: 1 } })
    .limit(SAMPLE)
    .toArray()
  return {
    collection: name,
    ownerIdSystem: systemCount,
    ownerIdMissing: missingCount,
    ownerIdPresent: withOwner,
    systemSample: systemRows.map((doc) => ({ id: sampleId(doc), name: doc.name ?? null, mcaId: doc.mcaId ?? null })),
    missingSample: missingRows.map((doc) => ({ id: sampleId(doc), name: doc.name ?? null })),
  }
}

const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 })
try {
  await client.connect()
  const db = client.db(dbName)
  const listed = await db.listCollections().toArray()
  const names = new Set(listed.map((col) => col.name))
  const reports = []
  for (const name of KNOWN) {
    if (!names.has(name)) {
      reports.push({ collection: name, absent: true })
      continue
    }
    reports.push(await reportCollection(db, name, true))
  }
  for (const col of listed) {
    if (KNOWN.includes(col.name)) continue
    const report = await reportCollection(db, col.name, false)
    if (report && (report.ownerIdSystem > 0 || report.ownerIdMissing > 0)) reports.push(report)
  }
  const stamped = names.has('workspace_members')
    ? await db.collection('workspace_members').countDocuments({ addedBy: 'system' })
    : 0
  process.stdout.write(JSON.stringify({
    uri: uri.replace(/\/\/[^@/]+@/, '//'),
    db: dbName,
    readOnly: true,
    collections: reports,
    workspaceMembersAddedBySystem: stamped,
  }, null, 2) + '\n')
} catch (err) {
  process.stderr.write(`list-system-owners: database not reached (${err instanceof Error ? err.message : err})\n`)
  process.exitCode = 2
} finally {
  await client.close().catch(() => {})
}
