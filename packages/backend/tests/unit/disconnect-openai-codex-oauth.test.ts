/**
 * PCRED-AC-5 — a leftover Codex row stays, disconnected, and its secrets are deleted.
 *
 * @spec PCRED-REQ-5
 * @spec PCRED-REQ-7
 */
import { describe, expect, it } from "bun:test"
import { OPENAI_CODEX_OAUTH_REMOVED_MESSAGE, REMOVED_OPENAI_CODEX_OAUTH_TYPE } from "@teros/shared"
import migration from "../../src/migrations/20261207_004_disconnect_openai_codex_oauth"

type Doc = Record<string, unknown>

function dbWith(docs: Doc[]) {
  return {
    docs,
    collection(name: string) {
      if (name !== "user_providers") throw new Error(`unexpected collection ${name}`)
      return {
        async updateMany(filter: { providerType: string }, update: { $set: Doc; $unset: Doc }) {
          let modifiedCount = 0
          for (const doc of docs) {
            if (doc.providerType !== filter.providerType) continue
            Object.assign(doc, update.$set)
            for (const key of Object.keys(update.$unset)) delete doc[key]
            modifiedCount += 1
          }
          return { modifiedCount }
        },
      }
    },
  }
}

describe("disconnect openai-codex-oauth", () => {
  it("[PCRED-AC-5] an old Codex row stays disconnected and its secrets are removed", async () => {
    const db = dbWith([
      {
        providerId: "prov_codex",
        providerType: REMOVED_OPENAI_CODEX_OAUTH_TYPE,
        status: "active",
        isDefault: true,
        models: [{ modelId: "gpt-codex" }],
        encryptedData: "ciphertext",
        encryptionIv: "iv",
        encryptionTag: "tag",
        encryptionFormat: "aad",
      },
      {
        providerId: "prov_openai",
        providerType: "openai",
        status: "active",
        isDefault: false,
        encryptedData: "keep-me",
        encryptionIv: "iv2",
        encryptionTag: "tag2",
      },
    ])

    await migration.up(db as any)

    const codex = db.docs.find((doc) => doc.providerId === "prov_codex")
    const openai = db.docs.find((doc) => doc.providerId === "prov_openai")
    expect(db.docs).toHaveLength(2)
    expect(codex).toMatchObject({
      providerId: "prov_codex",
      providerType: REMOVED_OPENAI_CODEX_OAUTH_TYPE,
      status: "disabled",
      isDefault: false,
      models: [],
      errorMessage: OPENAI_CODEX_OAUTH_REMOVED_MESSAGE,
    })
    expect(codex).not.toHaveProperty("encryptedData")
    expect(codex).not.toHaveProperty("encryptionIv")
    expect(codex).not.toHaveProperty("encryptionTag")
    expect(codex).not.toHaveProperty("encryptionFormat")
    expect(openai).toMatchObject({ encryptedData: "keep-me", status: "active" })

    await migration.up(db as any)
    expect(db.docs.find((doc) => doc.providerId === "prov_codex")).not.toHaveProperty(
      "encryptedData",
    )
    expect(openai?.encryptedData).toBe("keep-me")
  })
})
