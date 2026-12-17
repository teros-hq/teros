/**
 * Acting on the user's behalf, and what an agent does when an app can't: the two sections of
 * both core prompts, the migration that adds them to the stored prompts, and the catalog lookup.
 */
import { beforeEach, describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import migration from "../../src/migrations/20261216_001_agent_prompts_acting_on_behalf"
import { buildCatalogList } from "../../src/services/agent-proxy-tools"
import { McaToolExecutor } from "../../src/services/mca-tool-executor"
import { InMemoryDb } from "./_in-memory-db"

const HEADING = "## Acting on the user's behalf"
const HEADINGS = [HEADING, "## When an app can't do it"]
const FILES = ["base-agent-core.md", "base-super-agent-core.md"]
const read = (file: string) =>
  readFileSync(join(import.meta.dir, "../../src/prompts", file), "utf8")

function section(prompt: string, heading: string): string {
  const start = prompt.indexOf(heading)
  expect(start).toBeGreaterThanOrEqual(0)
  return prompt.slice(start, prompt.indexOf("\n## ", start + 1))
}

describe("core prompts — acting for the user and what an app can't do", () => {
  for (const heading of HEADINGS) {
    it(`[ACTB-AC-1] both prompts carry the same "${heading}" section, once`, () => {
      const [agent, superAgent] = FILES.map(read)
      expect(section(agent, heading)).toBe(section(superAgent, heading))
      for (const prompt of [agent, superAgent]) expect(prompt.split(heading)).toHaveLength(2)
    })
  }
})

describe("the catalog lookup of every agent", () => {
  const entry = (mcaId: string, name: string, availability = {}) =>
    ({
      mcaId,
      name,
      description: `${name} app`,
      availability: { enabled: true, hidden: false, role: "user", ...availability },
    }) as any

  it("[ACTB-AC-6] lists what a person without an admin role sees, and marks the agent's own apps", async () => {
    const granola = { appId: "app_g", mcaId: "mca.granola", name: "granola" }
    const manager = {
      registerApp: async () => undefined,
      getToolsForApp: async () => ({ tools: [], status: "standby" }),
    } as any
    const service = {
      getAgentApps: async () => ({ apps: [{ app: { ...granola, mca: granola }, access: {} }] }),
      getChannelViewer: async () => null,
      listCatalog: async () => [
        entry("mca.notion", "Notion"),
        entry("mca.granola", "Granola"),
        entry("mca.hidden", "Hidden", { hidden: true }),
        entry("mca.off", "Off", { enabled: false }),
        entry("mca.admin", "Admin", { role: "admin" }),
      ],
    } as any
    const exec = new McaToolExecutor(manager, service, "agent_x", "ch_x", {
      userId: "user_1",
      workspaceId: "work_1",
    })
    await exec.initialize()

    expect(exec.getTools().map((tool) => tool.name)).toContain("list-catalog-apps")
    const result = await exec.executeTool("list-catalog-apps", {})
    expect(result.isError).toBe(false)
    expect(JSON.parse(result.output).apps).toEqual([
      { app: "Granola", mcaId: "mca.granola", description: "Granola app", youHaveIt: true },
      { app: "Notion", mcaId: "mca.notion", description: "Notion app", youHaveIt: false },
    ])
  })

  it("[ACTB-AC-6] leaves out an app the server still has to configure", () => {
    const apps = [entry("mca.a", "A"), entry("mca.b", "B")]
    const listed = buildCatalogList(apps, new Set(), (app) => app.mcaId === "mca.b")
    expect(listed.map((app) => app.mcaId)).toEqual(["mca.a"])
  })
})

describe("migration 20261216_001", () => {
  const BEFORE = "Edited by an operator.\n\n## How Teros works\n\nApps.\n"
  const CUSTOM = "A prompt with no headings.\n"
  let db: any
  const prompts = async () =>
    Promise.all(
      ["agent", "super-agent", "other"].map(
        async (coreId) => (await db.collection("agent_cores").findOne({ coreId })).systemPrompt,
      ),
    )

  beforeEach(async () => {
    db = new InMemoryDb()
    const cores = db.collection("agent_cores")
    await cores.insertOne({ coreId: "agent", systemPrompt: BEFORE })
    await cores.insertOne({ coreId: "super-agent", systemPrompt: CUSTOM })
    await cores.insertOne({ coreId: "other", systemPrompt: BEFORE })
  })

  it("[ACTB-AC-3] adds only the section to the two cores and keeps the rest of the text", async () => {
    await migration.up(db)
    const [agent, superAgent, other] = await prompts()
    expect(agent.startsWith(`Edited by an operator.\n\n${HEADING}\n`)).toBe(true)
    expect(agent.endsWith("\n\n## How Teros works\n\nApps.\n")).toBe(true)
    expect(superAgent.startsWith(`A prompt with no headings.\n\n${HEADING}\n`)).toBe(true)
    expect(other).toBe(BEFORE)
  })

  it("[ACTB-AC-4] a second run changes nothing, and undoing it restores the text", async () => {
    await migration.up(db)
    const once = await prompts()
    await migration.up(db)
    expect(await prompts()).toEqual(once)
    await migration.down!(db)
    expect(await prompts()).toEqual([BEFORE, CUSTOM, BEFORE])
  })
})
