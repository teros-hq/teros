/**
 * Integration test: workspace and account deletion erase what the Teros
 * Station keeps for them (Company OS documents, objects and their files,
 * installation secrets, Bindings) in the Teros database and in the Station's
 * own database, and nothing of another workspace or the Station's own keys.
 *
 * The data is written through the Station's real stores. Uses MONGODB_URI
 * (default local :27017) with throwaway database names. Skips if Mongo is down.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdtemp, readdir, readFile, rm, symlink, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { type Db, MongoClient } from "mongodb"
import { MongoBindingStore } from "../../../agent-apps-station/src/mongo-binding-store"
import { MongoDataStore } from "../../../agent-apps-station/src/mongo-data-store"
import { MongoSecretStore } from "../../../agent-apps-station/src/mongo-secret-store"
import { DeletionService } from "../../src/services/deletion-service"

const URI = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017"
const SUFFIX = `${Date.now()}_${randomBytes(3).toString("hex")}`
const STATION = "stn_teros_test"
const KEY = randomBytes(32)

let client: MongoClient
let available = false
let dir: string
let objectsDir: string
let volumesDir: string
const dropped: Db[] = []

beforeAll(async () => {
  try {
    client = await MongoClient.connect(URI, { serverSelectionTimeoutMS: 3000 })
    available = true
  } catch {
    console.warn("[deletion station data test] Mongo unreachable — skipping")
  }
})

afterAll(async () => {
  if (!available) return
  for (const db of dropped) await db.dropDatabase()
  await client.close()
  if (dir) await rm(dir, { recursive: true, force: true })
})

interface World {
  db: Db
  stationDb: Db | undefined
  own: Db
  service: DeletionService
  data: MongoDataStore
  secrets: MongoSecretStore
  bindings: MongoBindingStore
}

async function world(withStationDb: boolean, tag: string): Promise<World> {
  dir = dir ?? (await mkdtemp(join(tmpdir(), "teros-deletion-station-")))
  objectsDir = join(dir, `objects_${tag}`)
  volumesDir = join(dir, `volumes_${tag}`)
  const db = client.db(`teros_test_del_stn_${tag}_${SUFFIX}`)
  const stationDb = withStationDb ? client.db(`agentapps_test_del_${tag}_${SUFFIX}`) : undefined
  dropped.push(db, ...(stationDb ? [stationDb] : []))
  const own = stationDb ?? db
  const data = new MongoDataStore(db, {
    objectStoragePath: objectsDir,
    mountRoot: () => null,
    ...(stationDb ? { stationDb } : {}),
  })
  await data.ensureIndexes()
  const secrets = new MongoSecretStore(own, KEY)
  await secrets.ensureIndexes()
  const bindings = new MongoBindingStore(own, STATION)
  await bindings.ensureIndexes()
  const service = new DeletionService(db, {
    stationDatabase: stationDb?.databaseName,
    objectStoragePath: objectsDir,
    volumesBasePath: volumesDir,
  })
  return { db, stationDb, own, service, data, secrets, bindings }
}

async function seedWorkspace(w: World, workspaceId: string, ownerId: string) {
  const companyOs = `app_cos_${workspaceId}`
  const hello = `app_hello_${workspaceId}`
  const volumeId = `vol_${workspaceId}`
  await w.db.collection("workspaces").insertOne({ workspaceId, ownerId, type: "private", name: workspaceId, volumeId })
  await w.db.collection("volumes").insertOne({ volumeId, hostPath: join(volumesDir, "workspaces", volumeId), ownerId })
  await mkdir(join(volumesDir, "workspaces", volumeId, "company"), { recursive: true })
  await writeFile(join(volumesDir, "workspaces", volumeId, "company", "handbook.md"), `# ${workspaceId}`)
  await w.db.collection("workspace_members").insertOne({ workspaceId, userId: ownerId, role: "owner", status: "active" })
  await w.db.collection("apps").insertMany([
    { appId: companyOs, mcaId: "app.company-os", ownerId: workspaceId, ownerType: "workspace", name: "Company OS" },
    { appId: hello, mcaId: "app.hello", ownerId: workspaceId, ownerType: "workspace", name: "Hello" },
  ])
  const scope = { stationId: STATION, workspaceId, installationId: companyOs }
  await w.data.documents.put(scope, "employees", "e1", { name: `Ana of ${workspaceId}` })
  await w.data.documents.put(scope, "employees", "e2", { name: `Luis of ${workspaceId}` })
  const objectId = `obj_${randomBytes(16).toString("hex")}`
  await w.data.objects.put(
    scope,
    {
      objectId,
      url: `https://station.example.com/objects/${objectId}`,
      size: 8,
      contentType: "text/plain",
      visibility: "private",
      createdAt: new Date().toISOString(),
      workspaceId,
      installationId: companyOs,
    },
    Buffer.from("payslip!"),
  )
  await w.secrets.setInstallationSecrets(scope, { API_TOKEN: `secret-${workspaceId}` })
  w.bindings.set({ installationId: companyOs, bindingName: "greeter", targetInstallationId: hello, boundAt: new Date().toISOString() })
  await w.bindings.flush()
  await w.db.collection("agent_app_storage_notes").insertOne({ _installationId: hello, _documentId: "n1", text: "legacy" })
  await mkdir(join(objectsDir, hello), { recursive: true })
  await writeFile(join(objectsDir, hello, "obj_legacy"), "legacy-bytes")
  await w.db.collection("agent_app_objects").insertOne({ objectId: `obj_legacy_${workspaceId}`, installationId: hello })
  return { companyOs, hello, scope, objectId }
}

async function stationCounts(w: World, workspaceId: string, ids: { companyOs: string; hello: string }) {
  const documents = w.stationDb
    ? await w.own.collection("agent_app_documents").countDocuments({ workspaceId })
    : await w.db.collection("agent_app_storage_employees").countDocuments({ workspaceId })
  return {
    documents,
    objects: await w.own.collection("agent_app_objects").countDocuments({ workspaceId }),
    secrets: await w.own.collection("agent_app_installation_secrets").countDocuments({ workspaceId }),
    bindings: await w.own.collection("agent_apps_bindings").countDocuments({ installationId: ids.companyOs }),
    legacyDocs: await w.db.collection("agent_app_storage_notes").countDocuments({ _installationId: ids.hello }),
    legacyObjects: await w.db.collection("agent_app_objects").countDocuments({ installationId: ids.hello }),
    objectFiles: existsSync(join(objectsDir, "stations", STATION, workspaceId))
      ? (await readdir(join(objectsDir, "stations", STATION, workspaceId, ids.companyOs))).length
      : 0,
    legacyFiles: existsSync(join(objectsDir, ids.hello)),
    volumeFiles: existsSync(join(volumesDir, "workspaces", `vol_${workspaceId}`, "company", "handbook.md")),
    volumeRecord: await w.db.collection("volumes").countDocuments({ volumeId: `vol_${workspaceId}` }),
  }
}

const gone = { documents: 0, objects: 0, secrets: 0, bindings: 0, legacyDocs: 0, legacyObjects: 0, objectFiles: 0, legacyFiles: false, volumeFiles: false, volumeRecord: 0 }
const kept = { documents: 2, objects: 1, secrets: 1, bindings: 1, legacyDocs: 1, legacyObjects: 1, objectFiles: 1, legacyFiles: true, volumeFiles: true, volumeRecord: 1 }

for (const withStationDb of [true, false]) {
  describe(`AASTN-REQ-25: deleting a workspace erases its Station data (${withStationDb ? "Station database" : "Teros database"})`, () => {
    let w: World

    beforeEach(async () => {
      if (!available) return
      w = await world(withStationDb, withStationDb ? "own" : "shared")
      await w.db.dropDatabase()
      await w.stationDb?.dropDatabase()
      await rm(objectsDir, { recursive: true, force: true })
      await rm(volumesDir, { recursive: true, force: true })
      await w.data.ensureIndexes()
      await w.secrets.ensureIndexes()
      await w.bindings.ensureIndexes()
    })

    it("[AASTN-AC-46] removes the workspace's documents, objects, files, secrets, bindings and volume and leaves another workspace intact", async () => {
      if (!available) return
      const a = await seedWorkspace(w, "work_a", "user_a")
      const b = await seedWorkspace(w, "work_b", "user_b")
      await w.secrets.setSystemSecrets({ stationId: STATION, appId: "app.company-os" }, { LICENSE: "station-wide" })
      await w.secrets.setLinkSigningSecret({ stationId: STATION }, "link-secret")
      expect(await stationCounts(w, "work_a", a)).toEqual(kept)

      const report = await w.service.deleteWorkspace("work_a", "user_a")

      expect(await stationCounts(w, "work_a", a)).toEqual(gone)
      expect(await stationCounts(w, "work_b", b)).toEqual(kept)
      expect(await w.secrets.getInstallationSecrets(b.scope)).toEqual({ API_TOKEN: "secret-work_b" })
      expect((await w.data.documents.get(b.scope, "employees", "e1"))?.name).toBe("Ana of work_b")
      expect((await w.data.objects.read(STATION, b.objectId))?.toString()).toBe("payslip!")
      expect(await w.secrets.getSystemSecrets({ stationId: STATION, appId: "app.company-os" })).toEqual({ LICENSE: "station-wide" })
      expect(await w.secrets.getLinkSigningSecret({ stationId: STATION })).toBe("link-secret")
      expect(await w.db.collection("apps").countDocuments({ ownerId: "work_a" })).toBe(0)
      expect(await w.db.collection("apps").countDocuments({ ownerId: "work_b" })).toBe(2)
      const prefix = withStationDb ? `${w.own.databaseName}.` : ""
      expect(report[`${prefix}agent_app_installation_secrets`]).toBe(1)
      expect(report[`${prefix}agent_apps_bindings`]).toBe(1)
      expect(report[`${prefix}objects.files`]).toBe(1)
      const logged = await w.db.collection("deletion_log").distinct("collection")
      expect(logged).toContain(`${prefix}agent_app_installation_secrets`)

      expect(await w.service.deleteWorkspace("work_a", "user_a")).toEqual({})
      expect(await stationCounts(w, "work_b", b)).toEqual(kept)
    })

    it("[AASTN-AC-46] a deletion that fails midway keeps the installation ids, and running it again finishes", async () => {
      if (!available) return
      const a = await seedWorkspace(w, "work_a", "user_a")
      const failing = new DeletionService(w.db, { stationDatabase: w.stationDb?.databaseName, objectStoragePath: objectsDir, volumesBasePath: volumesDir })
      const target = w.own.collection("agent_app_installation_secrets")
      const proto = Object.getPrototypeOf(target)
      const realDeleteMany = proto.deleteMany
      proto.deleteMany = function (this: { collectionName: string }, ...args: unknown[]) {
        if (this.collectionName === "agent_app_installation_secrets") throw new Error("mongo went away")
        return realDeleteMany.apply(this, args)
      }
      try {
        await expect(failing.deleteWorkspace("work_a", "user_a")).rejects.toThrow("mongo went away")
      } finally {
        proto.deleteMany = realDeleteMany
      }
      expect(await w.db.collection("apps").countDocuments({ ownerId: "work_a" })).toBe(2)
      expect((await stationCounts(w, "work_a", a)).secrets).toBe(1)

      await w.service.deleteWorkspace("work_a", "user_a")
      expect(await stationCounts(w, "work_a", a)).toEqual(gone)
    })

    it("[AASTN-AC-46] deleting an account erases the Station data and volumes of its workspaces and of its own apps, not another account's", async () => {
      if (!available) return
      await w.db.collection("users").insertMany([
        { userId: "user_a", profile: { email: "a@example.com" } },
        { userId: "user_b", profile: { email: "b@example.com" } },
      ])
      const a = await seedWorkspace(w, "work_a", "user_a")
      const b = await seedWorkspace(w, "work_b", "user_b")
      await w.db.collection("apps").insertOne({ appId: "app_cos_user_a", mcaId: "app.company-os", ownerId: "user_a", ownerType: "user" })
      const personal = { stationId: STATION, workspaceId: "user_a", installationId: "app_cos_user_a" }
      await w.data.documents.put(personal, "employees", "p1", { name: "personal" })
      await w.secrets.setInstallationSecrets(personal, { K: "v" })

      await w.service.deleteUser("user_a", "user_a")

      expect(await stationCounts(w, "work_a", a)).toEqual(gone)
      expect(await stationCounts(w, "work_b", b)).toEqual(kept)
      expect(await w.data.documents.get(personal, "employees", "p1")).toBeNull()
      expect(await w.secrets.getInstallationSecrets(personal)).toEqual({})
      expect(await w.db.collection("apps").countDocuments({ ownerId: "user_a" })).toBe(0)
    })

    it("[AASTN-AC-46] never deletes an object file that resolves outside the objects directory", async () => {
      if (!available) return
      const a = await seedWorkspace(w, "work_a", "user_a")
      const elsewhere = join(dir, `elsewhere_${withStationDb}`)
      const foreign = join(elsewhere, "stations", STATION, "work_a", "inst1", "live-obj")
      await mkdir(dirname(foreign), { recursive: true })
      await writeFile(foreign, "another instance's object")
      const linkedTarget = join(dir, `linked_${withStationDb}`)
      await mkdir(join(linkedTarget, "inst2"), { recursive: true })
      await writeFile(join(linkedTarget, "inst2", "obj-link"), "behind a symlink")
      await mkdir(join(objectsDir, "stations", "stn_link"), { recursive: true })
      await symlink(linkedTarget, join(objectsDir, "stations", "stn_link", "work_a"))
      await w.own.collection("agent_app_objects").insertMany([
        { objectId: "obj_foreign", workspaceId: "work_a", installationId: "inst1", _stationId: STATION, path: foreign },
        { objectId: "obj_link", workspaceId: "work_a", installationId: "inst2", _stationId: "stn_link", path: join(objectsDir, "stations", "stn_link", "work_a", "inst2", "obj-link") },
      ])

      await w.service.deleteWorkspace("work_a", "user_a")

      expect(await readFile(foreign, "utf8")).toBe("another instance's object")
      expect(await readFile(join(linkedTarget, "inst2", "obj-link"), "utf8")).toBe("behind a symlink")
      expect(await stationCounts(w, "work_a", a)).toEqual(gone)
      expect(await w.own.collection("agent_app_objects").countDocuments({ workspaceId: "work_a" })).toBe(0)
    })

    it("[AASTN-AC-46] keeps a volume another workspace still uses, and one outside the volumes directory", async () => {
      if (!available) return
      const b = await seedWorkspace(w, "work_b", "user_b")
      await w.db.collection("workspaces").insertOne({ workspaceId: "work_c", ownerId: "user_c", type: "private", volumeId: "vol_work_b" })
      const outside = join(dir, `outside_${withStationDb}`)
      await mkdir(outside, { recursive: true })
      await writeFile(join(outside, "keep.txt"), "not a volume")
      await w.db.collection("workspaces").insertOne({ workspaceId: "work_d", ownerId: "user_d", type: "private", volumeId: "vol_work_d" })
      await w.db.collection("volumes").insertOne({ volumeId: "vol_work_d", hostPath: outside })

      await w.service.deleteWorkspace("work_c", "user_c")
      await w.service.deleteWorkspace("work_d", "user_d")

      expect(await stationCounts(w, "work_b", b)).toEqual(kept)
      expect(existsSync(join(outside, "keep.txt"))).toBe(true)
      expect(await w.db.collection("workspaces").countDocuments({ workspaceId: { $in: ["work_c", "work_d"] } })).toBe(0)
    })
  })
}
