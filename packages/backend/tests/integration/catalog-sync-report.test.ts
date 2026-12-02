/**
 * Catalogue sync asked for from a running backend (CADM-REQ-3): it reports what it
 * added, changed and rejected, keeps going past a broken app folder, and never
 * removes the catalogue entry of a folder that is there but broken.
 *
 * Uses MONGODB_URI (default local :27017) with a unique db name that is dropped
 * afterwards; skips when Mongo is unreachable.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { cpSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { type Db, MongoClient } from "mongodb"
import { syncMcas } from "../../src/scripts/sync-mcas"

const URI = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017"
const DB_NAME = `teros_test_catalogsync_${Date.now()}`
const REPO_MCAS = resolve(import.meta.dir, "../../../../mcas")

let client: MongoClient
let db: Db
let available = false

beforeAll(async () => {
  try {
    client = await MongoClient.connect(URI, { serverSelectionTimeoutMS: 3000 })
    db = client.db(DB_NAME)
    available = true
  } catch {
    console.warn("[catalog sync report test] Mongo unreachable — skipping")
    if (process.env.CI) throw new Error("MongoDB is unreachable: in CI this suite must run, not skip")
  }
})

afterAll(async () => {
  if (available) {
    await db.dropDatabase()
    await client.close()
  }
})

function fixtureDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "catalog-sync-"))
  cpSync(join(REPO_MCAS, "mca.teros.datetime"), join(dir, "mca.teros.datetime"), {
    recursive: true,
    filter: (src) => !src.includes("node_modules"),
  })
  return dir
}

describe("catalogue sync report", () => {
  beforeEach(async () => {
    if (!available) return
    await db.dropDatabase()
  })

  it("[CADM-AC-3] reports a valid new app as added and a broken one as rejected with its reason", async () => {
    if (!available) return
    const dir = fixtureDir()
    cpSync(join(dir, "mca.teros.datetime"), join(dir, "mca.example.broken"), { recursive: true })
    writeFileSync(
      join(dir, "mca.example.broken", "manifest.json"),
      '{ "id": "mca.example.broken", ',
    )

    const report = await syncMcas(false, db, { onInvalid: "collect", mcasDir: dir })

    expect(report?.added).toEqual(["mca.teros.datetime"])
    expect(report?.rejected).toEqual([
      { dir: "mca.example.broken", reasons: ["manifest.json is not valid JSON"] },
    ])
    expect(await db.collection("mca_catalog").countDocuments({ mcaId: "mca.teros.datetime" })).toBe(
      1,
    )
  })

  it("reports nothing changed on a second sync, and a changed manifest as changed", async () => {
    if (!available) return
    const dir = fixtureDir()
    await syncMcas(false, db, { onInvalid: "collect", mcasDir: dir })
    expect((await syncMcas(false, db, { onInvalid: "collect", mcasDir: dir }))?.changed).toEqual([])

    const path = join(dir, "mca.teros.datetime", "manifest.json")
    const manifest = JSON.parse(await Bun.file(path).text())
    writeFileSync(
      path,
      JSON.stringify({ ...manifest, description: `${manifest.description} (edited)` }),
    )
    const report = await syncMcas(false, db, { onInvalid: "collect", mcasDir: dir })
    expect(report?.changed).toEqual(["mca.teros.datetime"])
    expect(report?.added).toEqual([])
  })

  it("keeps the catalogue entry of an app whose folder is there but broken", async () => {
    if (!available) return
    const dir = fixtureDir()
    await syncMcas(false, db, { onInvalid: "collect", mcasDir: dir })
    writeFileSync(join(dir, "mca.teros.datetime", "manifest.json"), "{ not json")

    const report = await syncMcas(false, db, { onInvalid: "collect", mcasDir: dir })

    expect(report?.removed).toEqual([])
    expect(report?.rejected.map((r) => r.dir)).toEqual(["mca.teros.datetime"])
    expect(await db.collection("mca_catalog").countDocuments({ mcaId: "mca.teros.datetime" })).toBe(
      1,
    )
  })
})
