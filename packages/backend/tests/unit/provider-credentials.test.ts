import { describe, expect, it } from "bun:test"
import { getProviderAdapterRegistry, LLMClientFactory } from "@teros/core"
import {
  PROVIDER_TYPE_IDS,
  REMOVED_ANTHROPIC_OAUTH_TYPE,
  REMOVED_OPENAI_CODEX_OAUTH_TYPE,
} from "@teros/shared"
import {
  createAddProviderHandler,
  VALID_PROVIDER_TYPES,
} from "../../src/handlers/domains/provider/add"
import { createStartOAuthHandler } from "../../src/handlers/domains/provider/start-oauth"
import { terosProviderAvailable } from "../../src/models/providers/teros"
import { ProviderService, presentRemovedProvider } from "../../src/services/provider-service"

describe("provider credentials", () => {
  it("[PCRED-AC-1] the factory rejects the removed provider and an Anthropic client with no key", async () => {
    await expect(
      LLMClientFactory.create({
        provider: REMOVED_ANTHROPIC_OAUTH_TYPE,
        anthropic: { apiKey: "x", model: "m" },
      } as any),
    ).rejects.toThrow(/Unknown LLM provider/)
    await expect(
      LLMClientFactory.create({
        provider: "anthropic",
        anthropic: { apiKey: "", model: "claude-sonnet-4-5" },
      } as any),
    ).rejects.toThrow(/Add an Anthropic provider/)
  })

  it("[PCRED-AC-3] a stored row is presented disconnected and without its secret fields", () => {
    const shown = presentRemovedProvider({
      providerId: "prov_old",
      userId: "u1",
      providerType: REMOVED_ANTHROPIC_OAUTH_TYPE,
      displayName: "Claude Max",
      models: [{ modelId: "m" } as any],
      priority: 1,
      status: "active",
      isDefault: true,
      encryptedData: "ciphertext",
      encryptionIv: "iv",
      encryptionTag: "tag",
      createdAt: "t",
      updatedAt: "t",
    })
    expect(shown.status).toBe("disabled")
    expect(shown.isDefault).toBe(false)
    expect(shown.models).toEqual([])
    expect(shown.errorMessage).toMatch(/API key/)
    expect((shown as { encryptedData?: string }).encryptedData).toBeUndefined()
  })

  it("[PCRED-AC-3] starting OAuth for the removed type is rejected", async () => {
    const handler = createStartOAuthHandler()
    await expect(
      handler({ userId: "u1" } as any, { providerType: REMOVED_ANTHROPIC_OAUTH_TYPE }),
    ).rejects.toMatchObject({
      code: "PROVIDER_REMOVED",
    })
  })

  it("[PCRED-AC-5] a Codex row is presented disconnected and OAuth for it is rejected", async () => {
    const shown = presentRemovedProvider({
      providerId: "prov_codex",
      userId: "u1",
      providerType: REMOVED_OPENAI_CODEX_OAUTH_TYPE,
      displayName: "ChatGPT",
      models: [{ modelId: "m" } as any],
      priority: 1,
      status: "active",
      isDefault: true,
      encryptedData: "ciphertext",
      encryptionIv: "iv",
      encryptionTag: "tag",
      createdAt: "t",
      updatedAt: "t",
    })
    expect(shown.status).toBe("disabled")
    expect(shown.isDefault).toBe(false)
    expect(shown.models).toEqual([])
    expect(shown.errorMessage).toMatch(/OpenAI provider with an API key/)
    expect((shown as { encryptedData?: string }).encryptedData).toBeUndefined()
    const handler = createStartOAuthHandler()
    await expect(
      handler({ userId: "u1" } as any, { providerType: REMOVED_OPENAI_CODEX_OAUTH_TYPE }),
    ).rejects.toMatchObject({
      code: "PROVIDER_REMOVED",
    })
    await expect(
      LLMClientFactory.create({ provider: REMOVED_OPENAI_CODEX_OAUTH_TYPE } as any),
    ).rejects.toThrow(/Unknown LLM provider/)
  })

  /**
   * @spec PCRED-REQ-7
   */
  it("[PCRED-AC-5] openai-codex-oauth cannot be added", async () => {
    const calls: string[] = []
    const providerService = new Proxy(
      {},
      {
        get(_target, prop) {
          return () => {
            calls.push(String(prop))
            throw new Error(`provider service ${String(prop)} was called`)
          }
        },
      },
    )
    const handler = createAddProviderHandler(providerService as any)
    await expect(
      handler({ userId: "u1", sessionId: "s", connectionId: "c" } as any, {
        providerType: "openai-codex-oauth",
        displayName: "Codex",
        auth: { apiKey: "sk-env-not-stored" },
      }),
    ).rejects.toMatchObject({ code: "INVALID_PROVIDER_TYPE" })
    expect(calls).toEqual([])
    expect(VALID_PROVIDER_TYPES).not.toContain("openai-codex-oauth")
  })

  /**
   * Adding a provider takes its id from the registry. The API key is the one
   * stored on the provider record. An environment variable is not a key.
   *
   * @spec PREG-REQ-1
   * @spec PCRED-REQ-1
   * @spec PREG-REQ-3
   */
  it("[PREG-AC-1] an added provider id comes from the registry, and a missing stored key does not fall back to the environment", async () => {
    process.env.OPENAI_API_KEY = "sk-env-fallback"
    process.env.TEROS_EXTRA_PROVIDERS = "openai-codex-oauth"
    expect([...VALID_PROVIDER_TYPES]).toEqual(
      [...PROVIDER_TYPE_IDS].filter((type) => type !== "teros" || terosProviderAvailable()),
    )
    const registry = getProviderAdapterRegistry()
    for (const id of registry.ids()) {
      const adapter = registry.get(id)
      expect(adapter).toBeDefined()
      for (const field of adapter!.credentialFields) {
        expect(field.source).not.toBe("env" as string)
        if (field.name === "apiKey") expect(field.source).toBe("secret")
      }
    }

    const openai = {
      providerId: "prov_openai",
      userId: "u1",
      providerType: "openai",
      displayName: "OpenAI",
      status: "active",
    }
    const codex = {
      providerId: "prov_codex",
      userId: "u1",
      providerType: REMOVED_OPENAI_CODEX_OAUTH_TYPE,
      displayName: "ChatGPT",
      status: "active",
      encryptedData: "ciphertext",
      encryptionIv: "iv",
      encryptionTag: "tag",
    }
    const db = {
      collection: () => ({
        findOne: async (filter: { providerId?: string }) =>
          filter.providerId === "prov_codex"
            ? codex
            : filter.providerId === "prov_openai"
              ? openai
              : null,
      }),
    }
    const service = new ProviderService(db as any)
    expect(await service.getProviderSecrets("u1", "prov_openai")).toBeNull()
    expect(await service.getProviderSecrets("u1", "prov_codex")).toBeNull()
  })
})
