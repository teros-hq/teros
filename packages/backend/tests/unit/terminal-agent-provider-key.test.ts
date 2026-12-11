import { describe, expect, it } from "bun:test"
import type { WsHandlerContext } from "@teros/shared"
import { register } from "../../src/handlers/domains/terminal/index"
import { PtyManager } from "../../src/services/pty-manager"
import { envForPinnedProvider, ProviderKeyError } from "../../src/services/terminal/agent-provider-key"

const providers = (list: any[], secrets: Record<string, any>) => ({
  listUserProviders: async () => list,
  getProviderSecrets: async (_user: string, providerId: string) => secrets[providerId] ?? null,
})

const anthropic = { providerId: "p1", providerType: "anthropic", status: "active", displayName: "Anthropic" }
const minimax = { providerId: "p2", providerType: "minimax", status: "active", displayName: "MiniMax" }
const openai = {
  providerId: "p6",
  providerType: "openai-compatible",
  status: "active",
  isDefault: true,
  config: { baseUrl: "https://llm.example/v1" },
  defaultModelId: "m_b",
  models: [
    { modelId: "m_a", modelString: "alpha" },
    { modelId: "m_b", modelString: "beta" },
  ],
}

describe("the provider key a session runs on is the one provider that was asked for", () => {
  it("[PCRED-AC-2] an Anthropic pin is ANTHROPIC_API_KEY and nothing else", async () => {
    const env = await envForPinnedProvider(
      providers([anthropic, minimax], { p1: { apiKey: "sk-ant-test" }, p2: { apiKey: "mm-other" } }) as any,
      "u_owner",
      "p1",
      { allowedTypes: ["anthropic", "minimax"], missingProviderMessage: "no pin" },
    )
    expect(env).toEqual({ ANTHROPIC_API_KEY: "sk-ant-test" })
  })

  it("[PCRED-AC-2] a MiniMax pin is its Anthropic-compatible endpoint and token", async () => {
    const env = await envForPinnedProvider(
      providers([minimax, anthropic], { p2: { apiKey: "mm-key" }, p1: { apiKey: "sk-ant" } }) as any,
      "u_owner",
      "p2",
      { allowedTypes: ["anthropic", "minimax"], missingProviderMessage: "no pin" },
    )
    expect(env).toEqual({
      ANTHROPIC_BASE_URL: "https://api.minimax.io/anthropic",
      ANTHROPIC_AUTH_TOKEN: "mm-key",
    })
  })

  it("[PCRED-AC-2] a pin with no API key fails and does not use another provider", async () => {
    await expect(
      envForPinnedProvider(
        providers([anthropic, minimax], { p1: { accessToken: "oauth" }, p2: { apiKey: "mm-key" } }) as any,
        "u_owner",
        "p1",
        { allowedTypes: ["anthropic", "minimax"], missingProviderMessage: "no pin" },
      ),
    ).rejects.toBeInstanceOf(ProviderKeyError)
  })

  it("[PCRED-AC-2] no pin, no owner or no provider service throws the caller's message", async () => {
    await expect(
      envForPinnedProvider(providers([], {}) as any, "u_owner", "", {
        allowedTypes: ["anthropic"],
        missingProviderMessage: "pin an API-key provider",
      }),
    ).rejects.toThrow(/pin an API-key provider/)
    await expect(
      envForPinnedProvider(null, "u_owner", "p1", {
        allowedTypes: ["anthropic"],
        missingProviderMessage: "pin an API-key provider",
      }),
    ).rejects.toThrow(/pin an API-key provider/)
  })

  it("[TW-AC-30] an OpenAI-compatible pin is only that provider, default model first", async () => {
    const env = await envForPinnedProvider(
      providers([anthropic, openai], { p1: { apiKey: "sk-ant" }, p6: { apiKey: "sk-compat" } }) as any,
      "u_owner",
      "p6",
      { allowedTypes: ["anthropic", "minimax", "openai", "openai-compatible"], missingProviderMessage: "no pin" },
    )
    expect(env).toEqual({
      OPENAI_BASE_URL: "https://llm.example/v1",
      OPENAI_API_KEY: "sk-compat",
      TEROS_MODELS: "beta alpha",
    })
  })

  it("[TW-AC-30] an OpenAI pin with no base URL of its own points at OpenAI", async () => {
    const env = await envForPinnedProvider(
      providers(
        [{ providerId: "p5", providerType: "openai", status: "active", config: { model: "gpt-x" } }],
        { p5: { apiKey: "sk-openai" } },
      ) as any,
      "u_owner",
      "p5",
      { allowedTypes: ["openai", "openai-compatible"], missingProviderMessage: "no pin" },
    )
    expect(env).toEqual({
      OPENAI_BASE_URL: "https://api.openai.com/v1",
      OPENAI_API_KEY: "sk-openai",
      TEROS_MODELS: "gpt-x",
    })
  })
})

describe("who gets that key", () => {
  async function setup(opts: { pin?: string | null } = {}) {
    const manager = new PtyManager({ broadcastToTopic() {} } as any)
    const started: Array<{ terminalId: string; createdBy: string; env: unknown }> = []
    const host = {
      appId: "app_bash_a",
      key: "app_bash_a",
      container: "teros-term-fake",
      workspaceId: "work_a",
      runScript: async () => ({ code: 0, stdout: "", stderr: "" }),
    }
    manager.useTermHosts({
      stackId: "teros_test",
      all: () => [],
      running: async () => host,
      ensure: async () => host,
      discover: async () => [],
    } as any)
    ;(manager as any).createInHost = async (
      _host: unknown,
      terminalId: string,
      _cols: number,
      _rows: number,
      _workspace: string,
      meta: { createdBy: string },
      options: { env?: unknown },
    ) => {
      started.push({ terminalId, createdBy: meta.createdBy, env: options.env })
    }
    const handlers = new Map<string, (ctx: WsHandlerContext, data: unknown) => Promise<any>>()
    register({ register: (a: string, h: any) => handlers.set(a, h) } as any, {
      pubSubService: {
        subscribeSession() {},
        unsubscribeSession() {},
        broadcastToTopic() {},
      } as any,
      ptyManager: manager,
      mcaService: {
        getApp: async (appId: string) => ({ appId, ownerId: "work_a", mcaId: "mca.teros.bash" }),
      } as any,
      mcaManager: {} as any,
      db: {
        collection: (name: string) => ({
          findOne: async (filter: any) => {
            if (name === "workspaces") return { workspaceId: filter.workspaceId, ownerId: "u_owner", status: "active" }
            if (name === "agents" && opts.pin !== undefined) {
              return { agentId: filter.agentId, selectedProviderId: opts.pin }
            }
            return null
          },
        }),
      } as any,
      providerService: providers([anthropic], { p1: { apiKey: "sk-ant-owner" } }) as any,
      identities: {
        human: async (id: string) => ({ kind: "human", id, name: id }),
        agent: async () => ({ kind: "agent", id: "agent_rex", name: "Rex" }),
      },
    })
    const create = (ctx: Partial<WsHandlerContext>, terminalId: string, extra: Record<string, unknown> = {}) =>
      handlers.get("terminal.create")!({ ip: "127.0.0.1", ...ctx } as any, {
        terminalId,
        appId: "app_bash_a",
        subscribe: false,
        ...extra,
      }).catch((err: Error) => err.message)
    return { create, started }
  }

  it("[TW-AC-30] an agent session gets the key of the provider pinned on that agent", async () => {
    const { create, started } = await setup({ pin: "p1" })
    await create({ userId: "u_owner", sessionId: "mca:app_term_a" }, "t_claude", { agentId: "agent_rex" })
    expect(started).toEqual([
      {
        terminalId: "t_claude",
        createdBy: "agent:app_term_a",
        env: { ANTHROPIC_API_KEY: "sk-ant-owner" },
      },
    ])
  })

  it("[TW-AC-30] an agent session with no pin gets no key", async () => {
    const { create, started } = await setup({ pin: null })
    await create({ userId: "u_owner", sessionId: "mca:app_term_a" }, "t_shell", { agentId: "agent_rex" })
    expect(started).toEqual([{ terminalId: "t_shell", createdBy: "agent:app_term_a", env: undefined }])
  })

  it("[TW-AC-30] a person's session gets nothing injected", async () => {
    const { create, started } = await setup({ pin: "p1" })
    await create({ userId: "u_owner", sessionId: "sess_owner" }, "t_mine")
    expect(started).toEqual([{ terminalId: "t_mine", createdBy: "u_owner", env: undefined }])
  })
})
