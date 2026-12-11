/**
 * Starting the backend without a Mongo target throws. It does not connect to
 * mongodb://localhost:27017. An unreadable database secret throws the same way.
 *
 * @spec MONGO-REQ-1
 */
import { afterAll, describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "../../../..")
const secretsDir = join(root, ".secrets/system")
const encryptionFile = join(secretsDir, "encryption.json")
const databaseFile = join(secretsDir, "database.json")
const createdEncryption = !existsSync(encryptionFile)

function childEnv(extra: Record<string, string | undefined> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (key === "MONGODB_URI" || key === "MONGODB_DATABASE" || key === "NODE_ENV") continue
    env[key] = value
  }
  env.NODE_ENV = "production"
  env.MCA_BASE_PATH = "/tmp/teros-mcas"
  env.TEROS_EDITION = "cloud"
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  return env
}

function startBackend() {
  return spawnSync(process.execPath, ["--no-env-file", "packages/backend/src/index.ts"], {
    cwd: root,
    env: childEnv(),
    encoding: "utf8",
    timeout: 120_000,
  })
}

describe("backend start refuses a missing Mongo target", () => {
  afterAll(() => {
    if (createdEncryption) rmSync(encryptionFile, { force: true })
    rmSync(databaseFile, { force: true })
  })

  it("[MONGO-AC-1] no URI and no database secret throws and does not connect to localhost:27017", () => {
    mkdirSync(secretsDir, { recursive: true })
    if (createdEncryption)
      writeFileSync(encryptionFile, JSON.stringify({ masterKey: "integration-test-only" }))
    rmSync(databaseFile, { force: true })

    const out = startBackend()
    const text = `${out.stdout}\n${out.stderr}`
    expect(out.status, text).toBe(1)
    expect(text).toContain("MONGODB_URI")
    expect(text).toContain("localhost:27017")
    expect(text).not.toContain("MongoDB connected")
  }, 120_000)

  it("[MONGO-AC-1] an unreadable database secret throws and does not connect", () => {
    mkdirSync(secretsDir, { recursive: true })
    if (createdEncryption && !existsSync(encryptionFile)) {
      writeFileSync(encryptionFile, JSON.stringify({ masterKey: "integration-test-only" }))
    }
    writeFileSync(databaseFile, "{")
    try {
      const invalid = startBackend()
      const invalidText = `${invalid.stdout}\n${invalid.stderr}`
      expect(invalid.status, invalidText).toBe(1)
      expect(invalidText).toMatch(/Invalid JSON|Could not read the Mongo secret/)
      expect(invalidText).not.toContain("MongoDB connected")
    } finally {
      rmSync(databaseFile, { force: true })
    }

    mkdirSync(databaseFile, { recursive: true })
    writeFileSync(
      join(databaseFile, "uri"),
      '{"uri":"mongodb://secret.internal:27017","database":"from_secret"}',
    )
    try {
      const denied = startBackend()
      const deniedText = `${denied.stdout}\n${denied.stderr}`
      expect(denied.status, deniedText).toBe(1)
      expect(deniedText).toMatch(/EISDIR|EACCES|permission denied|Could not read the Mongo secret/i)
      expect(deniedText).not.toContain("MongoDB connected")
      expect(deniedText).not.toContain("secret.internal")
    } finally {
      rmSync(databaseFile, { recursive: true, force: true })
    }
  }, 120_000)

  it("[MONGO-AC-1] the railway seed exits when MONGODB_URI or MONGODB_DATABASE is missing", () => {
    const env = childEnv()
    env.NODE_PATH = join(root, "packages/backend/node_modules")
    const out = spawnSync(
      process.execPath,
      ["--no-env-file", "docker/images/railway/seed-flags.mjs"],
      {
        cwd: root,
        env,
        encoding: "utf8",
        timeout: 30_000,
      },
    )
    const text = `${out.stdout}\n${out.stderr}`
    expect(out.status, text).toBe(1)
    expect(text).toContain("MONGODB_URI")
    expect(text).toContain("MONGODB_DATABASE")
    expect(text).not.toContain("mongodb://localhost:27017")
  })
})
