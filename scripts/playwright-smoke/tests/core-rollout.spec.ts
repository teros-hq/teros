/**
 * Agent-core gradual rollout — end-to-end via the real authenticated client (TER-412).
 *
 * The unit/integration suite covers the resolver + bucketing + applyCoreRollout
 * against Mongo directly. This spec covers what they can't:
 *  1. Happy path through window.teros as SUPER: cores are constants (FFC-REQ-6):
 *     an agent is born on the canonical `agent` core even with an experimental
 *     core active, setting a `core.*` rollout is refused, and apply reverts an
 *     agent moved off the canonical core back onto it.
 *  2. Negative authz: set-rollout / core-rollout-apply / clear-rollout /
 *     feature-flags-list are super-only (user2 = plain user → FORBIDDEN).
 *  3. Render: /admin/agent-cores loads for a super with no JS errors, shows the
 *     "Create core" action, and has no raw i18n keys leaking.
 *
 * Reversible + bounded: it creates its own throwaway core + agent, reverts the
 * agent with apply, and deactivates + deletes the core in finally — other specs
 * (workers:1, shared DB) see the DB as they left it.
 */
import { capturedErrors, expect, test } from "../fixtures"
import { openUserMenu } from "../helpers/dom"
import { attemptAction, evalTeros, wsRequest } from "../helpers/teros"
import { closeDb, deleteAgentCore } from "../helpers/db"

test.afterAll(async () => {
  await closeDb()
})

const FLAG = "core.agent"

type Denial = { resolved: boolean; message: string | null; code: string | null }
function expectDenied(r: Denial, code: string, msgContains: string, label: string): void {
  expect(r.resolved, `${label}: debía ser DENEGADO (super-only) pero tuvo ÉXITO`).toBe(false)
  expect(r.code, `${label}: code`).toBe(code)
  expect(r.message ?? "", `${label}: message`).toContain(msgContains)
}

test.describe("agent-core rollout @admin", () => {
  test.beforeEach(({ edition }) => {
    test.skip(edition === "self-hosted", "rollouts and their admin actions are cloud-only")
  })

  test("super: cores are constants → el agente nace en 'agent', core.* no tiene rollout y apply revierte al canónico", async ({
    superPage,
  }) => {
    // Resolve the stable core's modelId/defaultApps and the super's private workspace.
    const ctx = await evalTeros(superPage, async () => {
      const cores = (await window.teros.agent.listCores()).cores
      const stable = cores.find((c: { coreId: string }) => c.coreId === "agent")
      const wss = await window.teros.listWorkspaces()
      const priv = wss.find((w: { type: string }) => w.type === "private") || wss[0]
      return {
        modelId: stable?.modelId as string | undefined,
        defaultApps: (stable?.defaultApps as string[] | undefined) || [],
        wsId: priv?.workspaceId as string | undefined,
      }
    })
    expect(ctx.modelId, "modelId del core estable 'agent'").toBeTruthy()
    expect(ctx.wsId, "workspace privado del super").toBeTruthy()

    const expCoreId = `agent-rollout-smoke-${Date.now()}`
    let testAgentId = ""

    try {
      // 1. Create the experimental core (same model/apps as the stable one → reversible without drift).
      const created = await evalTeros(
        superPage,
        async (a: { expCoreId: string; modelId: string; defaultApps: string[] }) =>
          (
            await window.teros.agent.createCore({
              coreId: a.expCoreId,
              coreType: "agent",
              name: "Rollout Smoke",
              fullName: "Rollout Smoke Core",
              systemPrompt: "Experimental rollout-smoke core.",
              modelId: a.modelId,
              defaultApps: a.defaultApps,
            })
          ).core,
        { expCoreId, modelId: ctx.modelId as string, defaultApps: ctx.defaultApps },
      )
      expect(created.status, "create-core nace active").toBe("active")
      expect(created.coreType).toBe("agent")

      // 2. Create a test agent for the super (workspace-scoped → it is born in the canonical 'agent' core).
      testAgentId = await evalTeros(
        superPage,
        async (wsId: string) =>
          (
            await window.teros.agent.createAgent({
              name: "RolloutSmokeAgent",
              fullName: "Rollout Smoke Agent",
              role: "test",
              intro: "smoke",
              workspaceId: wsId,
            })
          ).agent.agentId,
        ctx.wsId as string,
      )
      expect(testAgentId, "agente de prueba creado").toBeTruthy()

      const coreIdOf = async (agentId: string): Promise<string | undefined> =>
        evalTeros(
          superPage,
          async (id: string) => {
            const r = await window.teros.admin.listAllAgents({ includeAll: true })
            return r.agents.find((a: { agentId: string }) => a.agentId === id)?.coreId
          },
          agentId,
        )
      expect(await coreIdOf(testAgentId), "el agente nace en el core canónico").toBe("agent")

      const refused = await attemptAction(superPage, "admin-api.feature-flags-set-rollout", {
        key: FLAG,
        value: expCoreId,
        percentage: 50,
      })
      expect(refused.resolved, "core.agent ya no es un flag de rollout").toBe(false)
      expect(refused.code, "code").toBe("INVALID_CORE_FLAG")
      expect(refused.message ?? "", "message").toContain("cores are constants")

      await wsRequest(superPage, "admin-api.agents-change-core", {
        agentId: testAgentId,
        coreId: expCoreId,
      })
      expect(await coreIdOf(testAgentId), "el agente quedó en el core experimental").toBe(expCoreId)

      const up = await evalTeros(superPage, () => window.teros.admin.applyCoreRollout("agent"))
      expect(up.reverted, "apply revirtió al menos el agente del super").toBeGreaterThanOrEqual(1)
      expect(await coreIdOf(testAgentId), "el agente volvió al core canónico").toBe("agent")
    } finally {
      // Cleanup — leave the DB as it was for the other specs (workers:1).
      await evalTeros(
        superPage,
        async (a: { agentId: string; core: string }) => {
          try {
            await window.teros.admin.applyCoreRollout("agent")
          } catch {}
          try {
            if (a.agentId) await window.teros.agent.deleteAgent(a.agentId)
          } catch {}
          try {
            await window.teros.agent.updateCore(a.core, { status: "inactive" })
          } catch {}
        },
        { agentId: testAgentId, core: expCoreId },
      )
      // Hard-delete the throwaway core (no delete-core WS surface) so re-runs
      // don't pile up inactive cores.
      await deleteAgentCore(expCoreId).catch(() => {})
    }
  })

  test("non-super: set-rollout / apply / clear-rollout / list-flags → FORBIDDEN", async ({
    user2Page,
  }) => {
    const SUPER = "Super admin privileges required"
    expectDenied(
      await attemptAction(user2Page, "admin-api.feature-flags-set-rollout", {
        key: FLAG,
        value: "agent",
        percentage: 10,
      }),
      "FORBIDDEN",
      SUPER,
      "set-rollout",
    )
    expectDenied(
      await attemptAction(user2Page, "admin-api.core-rollout-apply", { coreType: "agent" }),
      "FORBIDDEN",
      SUPER,
      "core-rollout-apply",
    )
    expectDenied(
      await attemptAction(user2Page, "admin-api.feature-flags-clear-rollout", { key: FLAG }),
      "FORBIDDEN",
      SUPER,
      "clear-rollout",
    )
    expectDenied(
      await attemptAction(user2Page, "admin-api.feature-flags-list", {}),
      "FORBIDDEN",
      SUPER,
      "feature-flags-list",
    )
  })

  test("render: AgentCoresWindow carga para super sin errores JS ni i18n crudo", async ({
    superPage,
  }) => {
    // Open the window like a real user: the "Agent Cores" entry of the person's menu
    // (Administration group). Navigating by URL does not trigger openWindow in the tiling manager.
    // The "Create core" button is accepted in the 3 locales (the browser's may vary).
    const CREATE_RE = /Create core|Crear core|코어 생성/
    await (await openUserMenu(superPage)).getByText("Agent Cores", { exact: true }).first().click()
    await superPage
      .waitForFunction(() => /Create core|Crear core|코어 생성/.test(document.body.innerText), null, {
        timeout: 12000,
      })
      .catch(() => {})
    await superPage.waitForTimeout(1000)

    const body = await superPage.evaluate(() => document.body.innerText)
    expect(CREATE_RE.test(body), `la ventana muestra el botón Create core. Body: ${body.slice(0, 200)}`).toBe(true)
    const rawKey = (body.match(/agentCores\.[a-zA-Z]+/) || [])[0]
    expect(rawKey, `clave i18n cruda filtrada en la UI: ${rawKey}`).toBeFalsy()

    // Exercise the redesigned editor (split master-detail rewrite, ~1100 LOC):
    // opening the create form must render the CoreForm field sections. The labels
    // coreId/name/fullName/version are literal in the form and never appear in the
    // list — so their presence proves the CoreForm actually rendered (catches a
    // crash/blank in the rewrite that the static check above would miss). The
    // create form uses the SAME CoreForm component as edit, so this covers both.
    await superPage.getByText(CREATE_RE).first().click()
    await superPage
      .waitForFunction(() => /\bfullName\b/i.test(document.body.innerText), null, { timeout: 8000 })
      .catch(() => {})
    const formBody = await superPage.evaluate(() => document.body.innerText)
    expect(
      // Case-insensitive: since 156e4deff the field labels are uppercased via CSS
      // (text-transform), and innerText returns the rendered "COREID" / "FULLNAME".
      /\bcoreId\b/i.test(formBody) && /\bfullName\b/i.test(formBody) && /\bversion\b/i.test(formBody),
      `el form de crear core rinde sus campos (CoreForm). Body: ${formBody.slice(0, 300)}`,
    ).toBe(true)

    // 0 JS errors AFTER exercising the form render (covers the new interaction).
    const errs = capturedErrors(superPage)
    const jsErrs = [...errs.console, ...errs.page]
    expect(jsErrs, `errores JS en AgentCoresWindow: ${jsErrs.slice(0, 3).join(" | ")}`).toHaveLength(0)
  })
})
