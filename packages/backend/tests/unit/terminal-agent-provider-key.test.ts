import { describe, expect, it } from "bun:test"
import type { WsHandlerContext } from "@teros/shared"
import { register } from "../../src/handlers/domains/terminal/index"
import { PtyManager } from "../../src/services/pty-manager"
import { agentSessionEnv } from "../../src/services/terminal/agent-provider-key"

const providers = (list: any[], secrets: Record<string, any>) => ({
  listUserProviders: async () => list,
  getProviderSecrets: async (_user: string, providerId: string) => secrets[providerId] ?? null,
})

describe("the provider keys a session an agent opens runs on", () => {
  it("[TW-AC-23] the owner's Anthropic provider key goes in as ANTHROPIC_API_KEY", async () => {
    const env = await agentSessionEnv(
      providers([{ providerId: "p1", providerType: "anthropic", status: "active" }], {
        p1: { apiKey: "sk-ant-test" },
      }) as any,
      "u_owner",
    )
    expect(env).toEqual({ ANTHROPIC_API_KEY: "sk-ant-test" })
  })

  it("[TW-AC-23] a MiniMax provider goes in as its Anthropic-compatible endpoint and token", async () => {
    const env = await agentSessionEnv(
      providers([{ providerId: "p2", providerType: "minimax" }], {
        p2: { apiKey: "mm-key" },
      }) as any,
      "u_owner",
    )
    expect(env).toEqual({
      ANTHROPIC_BASE_URL: "https://api.minimax.io/anthropic",
      ANTHROPIC_AUTH_TOKEN: "mm-key",
    })
  })

  it("[TW-AC-23] a provider that holds no API key (a subscription sign-in) is never used", async () => {
    const env = await agentSessionEnv(
      providers(
        [
          { providerId: "p3", providerType: "anthropic", status: "active" },
          { providerId: "p4", providerType: "anthropic", status: "disabled" },
        ],
        { p3: { accessToken: "oauth", refreshToken: "r" }, p4: { apiKey: "sk-off" } },
      ) as any,
      "u_owner",
    )
    expect(env).toBeNull()
  })

  it("[TW-AC-23] no provider, no owner or no provider service: nothing", async () => {
    expect(await agentSessionEnv(providers([], {}) as any, "u_owner")).toBeNull()
    expect(await agentSessionEnv(providers([], {}) as any, "")).toBeNull()
    expect(await agentSessionEnv(null, "u_owner")).toBeNull()
  })

  it("[TOM-AC-21] an Anthropic and an OpenAI-compatible provider both go in, the default OpenAI-compatible one first, its default model first", async () => {
    const env = await agentSessionEnv(
      providers(
        [
          { providerId: "p1", providerType: "anthropic", status: "active" },
          { providerId: "p5", providerType: "openai", status: "active" },
          {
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
          },
        ],
        { p1: { apiKey: "sk-ant" }, p5: { apiKey: "sk-openai" }, p6: { apiKey: "sk-compat" } },
      ) as any,
      "u_owner",
    )
    expect(env).toEqual({
      ANTHROPIC_API_KEY: "sk-ant",
      OPENAI_BASE_URL: "https://llm.example/v1",
      OPENAI_API_KEY: "sk-compat",
      TEROS_MODELS: "beta alpha",
    })
  })

  it("[TOM-AC-21] an OpenAI provider with no base URL of its own points at OpenAI", async () => {
    const env = await agentSessionEnv(
      providers([{ providerId: "p5", providerType: "openai", status: "active", config: { model: "gpt-x" } }], {
        p5: { apiKey: "sk-openai" },
      }) as any,
      "u_owner",
    )
    expect(env).toEqual({
      OPENAI_BASE_URL: "https://api.openai.com/v1",
      OPENAI_API_KEY: "sk-openai",
      TEROS_MODELS: "gpt-x",
    })
  })
})

describe("who gets that key", () => {
  async function setup() {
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
          findOne: async (filter: any) =>
            name === "workspaces"
              ? { workspaceId: filter.workspaceId, ownerId: "u_owner", status: "active" }
              : null,
        }),
      } as any,
      providerService: providers([{ providerId: "p1", providerType: "anthropic" }], {
        p1: { apiKey: "sk-ant-owner" },
      }) as any,
      identities: {
        human: async (id: string) => ({ kind: "human", id, name: id }),
        agent: async () => ({ kind: "agent", id: "agent_rex", name: "Rex" }),
      },
    })
    const create = (ctx: Partial<WsHandlerContext>, terminalId: string, preset: string) =>
      handlers.get("terminal.create")!({ ip: "127.0.0.1", ...ctx } as any, {
        terminalId,
        appId: "app_bash_a",
        preset,
        subscribe: false,
      }).catch((err: Error) => err.message)
    return { create, started }
  }

  it("[TW-AC-23] every session an agent opens gets the owner's key, its plain shell too", async () => {
    const { create, started } = await setup()
    await create({ userId: "u_owner", sessionId: "mca:app_term_a" }, "t_claude", "shell")
    await create({ userId: "u_owner", sessionId: "mca:app_term_a" }, "t_shell", "shell")
    expect(started).toEqual([
      {
        terminalId: "t_claude",
        createdBy: "agent:app_term_a",
        env: { ANTHROPIC_API_KEY: "sk-ant-owner" },
      },
      { terminalId: "t_shell", createdBy: "agent:app_term_a", env: { ANTHROPIC_API_KEY: "sk-ant-owner" } },
    ])
  })

  it("[TW-AC-23] a person's session gets nothing injected: they sign in by themselves", async () => {
    const { create, started } = await setup()
    await create({ userId: "u_owner", sessionId: "sess_owner" }, "t_mine", "shell")
    expect(started).toEqual([{ terminalId: "t_mine", createdBy: "u_owner", env: undefined }])
  })
})
