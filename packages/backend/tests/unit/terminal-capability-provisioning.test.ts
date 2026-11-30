import { describe, expect, it } from "bun:test"
import { createUpdateAgentHandler } from "../../src/handlers/domains/agent/update"

function makeDb(stores: Record<string, any[]>) {
  const match = (doc: any, filter: any) =>
    Object.entries(filter ?? {}).every(([k, v]) => {
      if (v && typeof v === "object" && "$in" in v) return (v as any).$in.includes(doc[k])
      return doc[k] === v
    })
  return {
    collection: (name: string) => {
      const rows = (stores[name] ??= [])
      const find = (filter: any) => ({
        toArray: async () => rows.filter((d) => match(d, filter)),
        project: () => ({ toArray: async () => rows.filter((d) => match(d, filter)) }),
      })
      return {
        findOne: async (filter: any) => rows.find((d) => match(d, filter)) ?? null,
        find,
        updateOne: async (filter: any, update: any) => {
          const doc = rows.find((d) => match(d, filter))
          if (doc) Object.assign(doc, update.$set ?? {})
          return { matchedCount: doc ? 1 : 0, modifiedCount: doc ? 1 : 0 }
        },
      }
    },
  } as any
}

const WS = "work_team"
const ALICE = "user_alice"

function stores() {
  return {
    agents: [{ agentId: "agent_ada", ownerId: ALICE, workspaceId: WS, name: "Ada", status: "active" }],
    agent_cores: [],
    workspaces: [{ workspaceId: WS, ownerId: ALICE, status: "active" }],
    workspace_members: [],
    mca_catalog: [
      { mcaId: "mca.teros.terminal", "availability.system": true, status: "active" },
      { mcaId: "mca.teros.bash", "availability.system": true, status: "active" },
    ],
  }
}

const ctx = { userId: ALICE, sessionId: "s1" } as any

describe("switching an agent's Terminal on reaches its next message", () => {
  it("[TOM-AC-13] turning a system capability on provisions the agent's apps at once", async () => {
    const provisioned: Array<[string, string | undefined]> = []
    const mcaService = {
      ensureProvisionedApps: async (agentId: string, workspaceId?: string) => {
        provisioned.push([agentId, workspaceId])
      },
    }
    const handler = createUpdateAgentHandler(makeDb(stores()), null, mcaService as any)
    await handler(ctx, {
      agentId: "agent_ada",
      enabledSystemApps: ["mca.teros.bash", "mca.teros.terminal"],
    })
    expect(provisioned).toEqual([["agent_ada", WS]])
  })

  it("[TOM-AC-13] an update that does not touch capabilities provisions nothing", async () => {
    const provisioned: string[] = []
    const mcaService = {
      ensureProvisionedApps: async (agentId: string) => {
        provisioned.push(agentId)
      },
    }
    const handler = createUpdateAgentHandler(makeDb(stores()), null, mcaService as any)
    await handler(ctx, { agentId: "agent_ada", intro: "hi" })
    expect(provisioned).toEqual([])
  })

  it("[TOM-AC-13] a provisioning failure does not fail the saved update", async () => {
    const mcaService = {
      ensureProvisionedApps: async () => {
        throw new Error("catalog down")
      },
    }
    const handler = createUpdateAgentHandler(makeDb(stores()), null, mcaService as any)
    const result = await handler(ctx, { agentId: "agent_ada", enabledSystemApps: ["mca.teros.terminal"] })
    expect(result.agent.agentId).toBe("agent_ada")
  })
})
