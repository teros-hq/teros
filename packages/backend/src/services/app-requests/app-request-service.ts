/**
 * AppRequestService — the apps that agents ask a person for
 * (docs/specs/core/requests.md).
 *
 * The agent says which app and why. Teros works out what is missing (install,
 * connect or give access), does it when the person presses, and tells every
 * agent that asked. What is missing is never stored as a fact: it is worked out
 * from the app each time, so that what the person does elsewhere counts too.
 */
import type { AppAuthInfo } from "@teros/core"
import {
  APP_REQUEST_REASON_MAX,
  type AppRequestCard,
  type AppRequestStep,
  type WaitingAgent,
} from "@teros/shared"
import type { Db, Filter, UpdateFilter } from "mongodb"
import { COLLECTIONS, collection, newId, workspaceFilter } from "../../db"
import { formatOAuthProviderName, oauthProviderOf } from "../../auth/mca-oauth"
import { buildAvatarUrl } from "../../lib/avatar-url"
import type { App, AppViewer, McpCatalogEntry } from "../../types/database"
import { installScopeFor, type McaService } from "../mca-service"
import { dependencyPorts, installWithDependencies } from "../app-dependencies"
import {
  type AppRequestAsker,
  AppRequestError,
  type AppRequestRecord,
  type AppRequestWords,
  appsThatFit,
} from "./app-request-record"

/** What the requests need from the rest of Teros. */
export interface AppRequestDeps {
  mcas: Pick<
    McaService,
    | "listCatalog"
    | "getMcaFromCatalog"
    | "createWorkspaceApp"
    | "assertInstallable"
    | "setAppScope"
    | "generateDefaultAppName"
    | "grantAccess"
    | "hasAccess"
    | "liveRelayOf"
    | "isAppUsableBy"
  >
  /** The state of the connection, as the window of the app shows it. */
  authOf(userId: string, appId: string, mca: McpCatalogEntry): Promise<AppAuthInfo>
  /** The server still lacks what the app needs. */
  needsSetup(mca: McpCatalogEntry): boolean
  canWrite(workspaceId: string, userId: string): Promise<boolean>
  canAccessChannel(channelId: string, userId: string): Promise<boolean>
  /** The task stops with the app as its reason. @spec PREQ-REQ-3 */
  blockTask(request: AppRequestRecord, asker: AppRequestAsker): Promise<void>
  /** Whether the task waits for another answer of the person. */
  taskWaits(workspaceId: string, nodeId: string): Promise<boolean>
  /** The agent is told how it ended and its task goes on. @spec PREQ-REQ-9 */
  deliver(request: AppRequestRecord, asker: AppRequestAsker): Promise<void>
  /** The apps of the workspace have one more. */
  installed(workspaceId: string, app: App, mca: McpCatalogEntry): Promise<void>
  broadcast(workspaceId: string, event: Record<string, unknown>): void
  /** What this conversation waits for has changed. */
  changedIn(channelId: string): void
  now(): Date
}

/** Where an agent asks from. */
export interface AppRequestPlace {
  channelId: string
  agentId: string
}

/** What the agent is told when it asks. @spec PREQ-REQ-2 */
export type AppAsked =
  | { status: "requested"; request: AppRequestRecord }
  | { status: "usable"; app: string }
  | { status: "unavailable" }

/** The app as it is now for the agents that ask. */
interface Look {
  /** The agents that cannot use it. */
  pending: AppRequestAsker[]
  /** Null when all of them can. */
  step: AppRequestStep | null
  /** The app to connect. */
  target: App | null
  connects: boolean
  sharesAccount: boolean
  /** Whose conversation each one is. */
  people: Map<string, string>
}

const BUSY_MS = 60_000
const READY = new Set(["ready", "not_required"])
const isReady = (auth: AppAuthInfo) => READY.has(auth.status)
/** The name of who the window to sign in belongs to, when it is one people know. */
const windowOf = (mca: McpCatalogEntry) => {
  const provider = oauthProviderOf(mca)
  const name = formatOAuthProviderName(provider)
  return name === provider ? null : name
}
const duplicateKey = (e: unknown) => (e as { code?: number })?.code === 11000
const missingTarget = (e: unknown) => {
  const err = e as { code?: unknown; status?: unknown }
  return err?.code === "NOT_FOUND" || err?.status === 404
}
const firstLine = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n", 1)[0]

export class AppRequestService {
  constructor(
    private readonly db: Db,
    private readonly deps: AppRequestDeps,
  ) {}

  private get requests() {
    return collection<AppRequestRecord>(this.db, COLLECTIONS.appRequests)
  }

  // -------------------------------------------------------------------------
  // Asking
  // -------------------------------------------------------------------------

  /** @spec PREQ-REQ-2 */
  async ask(place: AppRequestPlace, input: { app: unknown; reason: unknown }): Promise<AppAsked> {
    const app = typeof input.app === "string" ? input.app.trim() : ""
    const reason = typeof input.reason === "string" ? input.reason.trim() : ""
    if (!app) throw new AppRequestError("INVALID_REQUEST", "app: say which app, by its id or name")
    if (!reason || reason.length > APP_REQUEST_REASON_MAX)
      throw new AppRequestError(
        "INVALID_REQUEST",
        `reason: say what it is for in one or two sentences, at most ${APP_REQUEST_REASON_MAX} characters (it has ${reason.length})`,
      )
    const offered = (await this.deps.mcas.listCatalog("active")).filter(
      (e) =>
        e.availability.enabled &&
        !e.availability.hidden &&
        e.availability.role === "user" &&
        !this.deps.needsSetup(e),
    )
    const fits = appsThatFit(offered, app)
    if (fits.length > 1)
      throw new AppRequestError(
        "AMBIGUOUS_APP",
        `"${app}" fits several apps. Ask again with the id of one: ${fits.join(", ")}`,
      )
    const mca = offered.find((e) => e.mcaId === fits[0])
    if (!mca || (await this.deps.authOf("", "", mca)).status === "needs_system_setup")
      return { status: "unavailable" }
    return this.open(place, mca, null, reason)
  }

  /** `show-app-auth` asks to connect one installation. @spec PREQ-REQ-10 */
  async askToConnect(
    place: AppRequestPlace,
    app: Pick<App, "appId" | "mcaId">,
  ): Promise<AppRequestRecord | null> {
    const mca = await this.deps.mcas.getMcaFromCatalog(app.mcaId)
    if (!mca) return null
    const asked = await this.open(place, mca, app.appId, null)
    return asked.status === "requested" ? asked.request : null
  }

  private async open(
    place: AppRequestPlace,
    mca: McpCatalogEntry,
    onlyAppId: string | null,
    reason: string | null,
  ): Promise<AppAsked> {
    const channel = await collection(this.db, COLLECTIONS.channels).findOne({
      channelId: place.channelId,
    })
    const workspaceId = channel?.workspaceId
    if (typeof workspaceId !== "string" || !workspaceId)
      throw new AppRequestError("INVALID_REQUEST", "An app is asked for from a conversation")
    const node = await collection(this.db, COLLECTIONS.todoNodes).findOne({
      $or: [
        { workspaceId, channelId: place.channelId },
        { workspaceId, reviewChannelId: place.channelId },
      ],
    })
    const at = this.deps.now()
    const asker: AppRequestAsker = {
      ...place,
      nodeId: node ? String(node.nodeId) : null,
      reason,
      asked: newId("areq"),
      at,
      told: false,
    }
    const look = await this.look(workspaceId, mca.mcaId, onlyAppId, [asker], null)
    if (!look.step) return { status: "usable", app: mca.name }
    if (asker.nodeId) {
      const refused = await this.requests.findOne(
        workspaceFilter<AppRequestRecord>(workspaceId, {
          mcaId: mca.mcaId,
          status: "refused",
          "askers.nodeId": asker.nodeId,
        } as Filter<AppRequestRecord>),
      )
      if (refused)
        throw new AppRequestError(
          "ALREADY_REFUSED",
          `The person already said no to ${mca.name} for this task. Look for another way.`,
        )
    }
    const { request, added } = await this.join(
      { workspaceId, mcaId: mca.mcaId, appName: mca.name, onlyAppId },
      this.answererOf(look, asker),
      asker,
      look,
    )
    if (added) {
      await this.deps.blockTask(request, asker)
      this.changed(request)
    }
    return { status: "requested", request }
  }

  /**
   * One open request per app and person: the agent joins the one there is, or
   * opens it. Asking again from the same conversation changes nothing.
   * @spec PREQ-REQ-4
   */
  private async join(
    what: Pick<AppRequestRecord, "workspaceId" | "mcaId" | "appName" | "onlyAppId">,
    userId: string,
    asker: AppRequestAsker,
    look: Pick<Look, "step" | "connects">,
  ): Promise<{ request: AppRequestRecord; added: boolean }> {
    const { workspaceId, mcaId, onlyAppId } = what
    const same = workspaceFilter<AppRequestRecord>(workspaceId, {
      userId,
      mcaId,
      status: "open",
      ...(onlyAppId ? { onlyAppId: { $in: [onlyAppId, null] } } : {}),
    } as Filter<AppRequestRecord>)
    const at = this.deps.now()
    for (;;) {
      const there = await this.requests.findOne(
        { ...same, "askers.channelId": asker.channelId } as Filter<AppRequestRecord>,
        { projection: { _id: 0 } },
      )
      if (there) return { request: there as AppRequestRecord, added: false }
      const joined = await this.requests.findOneAndUpdate(
        { ...same, "askers.channelId": { $ne: asker.channelId } } as Filter<AppRequestRecord>,
        {
          $push: { askers: asker },
          $set: { updatedAt: at, ...(onlyAppId ? { onlyAppId } : {}) },
        } as UpdateFilter<AppRequestRecord>,
        { returnDocument: "after", projection: { _id: 0 } },
      )
      if (joined) return { request: joined as AppRequestRecord, added: true }
      const request: AppRequestRecord = {
        ...what,
        requestId: newId("areq"),
        userId,
        status: "open",
        askers: [asker],
        step: (look.step as AppRequestStep).kind,
        connects: look.connects,
        pressed: null,
        by: null,
        said: null,
        undelivered: false,
        busyUntil: at,
        createdAt: asker.at,
        updatedAt: at,
        resolvedAt: null,
      }
      try {
        await this.requests.insertOne({ ...request })
        return { request, added: true }
      } catch (e) {
        // Another agent has just opened it: join that one.
        if (!duplicateKey(e)) throw e
      }
    }
  }

  // -------------------------------------------------------------------------
  // What is missing
  // -------------------------------------------------------------------------

  /** @spec PREQ-REQ-2, PREQ-REQ-8 */
  private async look(
    workspaceId: string,
    mcaId: string,
    onlyAppId: string | null,
    askers: AppRequestAsker[],
    pressedAppId: string | null,
  ): Promise<Look> {
    const { mcas, authOf } = this.deps
    const [mca, channels, apps] = await Promise.all([
      mcas.getMcaFromCatalog(mcaId),
      collection(this.db, COLLECTIONS.channels)
        .find(
          { channelId: { $in: askers.map((a) => a.channelId) } },
          { projection: { channelId: 1, userId: 1, scope: 1 } },
        )
        .toArray(),
      collection<App>(this.db, COLLECTIONS.apps)
        .find({
          ownerId: workspaceId,
          ownerType: "workspace",
          mcaId,
          status: "active",
          ...(onlyAppId ? { appId: onlyAppId } : {}),
        })
        .sort({ createdAt: 1 })
        .toArray(),
    ])
    const viewers = new Map<string, AppViewer>(
      channels.map((c) => [
        String(c.channelId),
        { userId: String(c.userId), channelScope: c.scope === "shared" ? "shared" : "personal" },
      ]),
    )
    const people = new Map([...viewers].map(([id, v]) => [id, v.userId]))
    const here = (asker: AppRequestAsker, app: App) => {
      const viewer = viewers.get(asker.channelId)
      return viewer !== undefined && mcas.isAppUsableBy(app, viewer)
    }
    const known = await Promise.all(
      apps.map(async (app) => {
        const [auth, twin] = await Promise.all([
          mca ? authOf(app.installedBy ?? "", app.appId, mca) : null,
          mcas.liveRelayOf(app),
        ])
        const given = await Promise.all(
          askers.map(
            async (a) =>
              (await mcas.hasAccess(a.agentId, app.appId)) ||
              (twin !== null && (await mcas.hasAccess(a.agentId, twin.appId))),
          ),
        )
        return { app, auth, ready: auth !== null && isReady(auth), given }
      }),
    )
    const pending = askers.filter(
      (a, i) => !known.some((k) => k.ready && k.given[i] && here(a, k.app)),
    )
    const none = { pending, target: null, connects: false, sharesAccount: false, people }
    if (!pending.length) return { ...none, step: null }

    const usable = known.filter((k) => pending.every((a) => here(a, k.app)))
    const ready = usable.filter((k) => k.ready)
    if (ready.length) {
      const accounts = ready.map(({ app }) => ({ appId: app.appId, name: app.name }))
      return { ...none, step: { kind: "access", accounts } }
    }
    // Nobody can connect an app without an installer on record (MUW-REQ-29).
    const halfway = usable.filter((k) => k.app.installedBy)
    const target =
      halfway.find((k) => k.app.appId === pressedAppId) ??
      halfway.find((k) => k.given.some(Boolean)) ??
      halfway[0]
    if (target) {
      const { app, auth } = target
      const fields = auth?.authType === "apikey" ? (auth.apikey?.fields ?? []) : null
      return {
        ...none,
        target: app,
        connects: true,
        sharesAccount: app.scope === "shared",
        step: {
          kind: "connect",
          appId: app.appId,
          keys:
            fields?.map((f) => ({
              name: f.name,
              label: f.label,
              hint: f.hint ?? null,
              required: f.required,
            })) ?? null,
          via: mca && !fields ? windowOf(mca) : null,
        },
      }
    }
    const before = mca && (await authOf("", "", mca))
    const connects = before !== null && !isReady(before)
    const shared =
      installScopeFor(mcaId) === "shared" ||
      pending.some((a) => viewers.get(a.channelId)?.channelScope === "shared")
    return { ...none, connects, sharesAccount: connects && shared, step: { kind: "install", connects, inWindow: connects && before?.authType === "oauth2" } }
  }

  private lookAt(r: AppRequestRecord): Promise<Look> {
    return this.look(r.workspaceId, r.mcaId, r.onlyAppId, r.askers, r.pressed?.appId ?? null)
  }

  /**
   * Who can answer: the installer when a shared app has to be connected, and
   * the person of the conversation in the rest. @spec PREQ-REQ-5
   */
  private answererOf(look: Look, asker: AppRequestAsker): string {
    if (look.step?.kind === "connect") return look.target?.installedBy as string
    return look.people.get(asker.channelId) as string
  }

  // -------------------------------------------------------------------------
  // The person
  // -------------------------------------------------------------------------

  /**
   * The button of the card: installs the app, marks that the person goes on to
   * connect it, or gives access. @spec PREQ-REQ-5, PREQ-REQ-7
   */
  async press(
    workspaceId: string,
    requestId: string,
    userId: string,
    appId?: string,
  ): Promise<AppRequestRecord> {
    const open = await this.openFor(workspaceId, requestId, userId)
    const request = await this.claim(open)
    try {
      const look = await this.lookAt(request)
      switch (look.step?.kind) {
        case "install":
          await this.mark(request, userId, await this.install(request, look, userId))
          break
        case "connect":
          await this.mark(request, userId, look.step.appId)
          break
        case "access": {
          const { accounts } = look.step
          const chosen = accounts.length === 1 ? accounts[0].appId : appId
          if (!accounts.some((a) => a.appId === chosen))
            throw new AppRequestError("CHOOSE_ACCOUNT", "Say with which of its accounts")
          await this.writeOrFail(workspaceId, userId)
          await this.mark(request, userId, chosen as string)
          break
        }
      }
    } finally {
      await this.release(request)
    }
    await this.refresh(requestId, workspaceId)
    return this.require(workspaceId, requestId)
  }

  private async install(request: AppRequestRecord, look: Look, userId: string): Promise<string> {
    const { workspaceId, mcaId } = request
    const { mcas } = this.deps
    await this.writeOrFail(workspaceId, userId)
    const asking = await collection(this.db, COLLECTIONS.channels).countDocuments(
      { channelId: { $in: look.pending.map((a) => a.channelId) }, scope: "shared" },
      { limit: 1 },
    )
    const share = asking > 0 && installScopeFor(mcaId) !== "shared"
    const mca = await mcas.getMcaFromCatalog(mcaId)
    if (!mca || !mca.availability.enabled || this.deps.needsSetup(mca))
      throw new AppRequestError("INSTALL_FAILED", `${request.appName} is not available any more`)
    let app: App
    try {
      // A name free for the whole workspace, so that sharing it cannot collide.
      const name = share
        ? await mcas.generateDefaultAppName(mcaId, workspaceId, {
            scope: "shared",
            installedBy: userId,
          })
        : ""
      app = (
        await installWithDependencies(dependencyPorts(this.db, mcas), { mcaId, workspaceId, userId }, () =>
          mcas.createWorkspaceApp(workspaceId, mcaId, name, userId),
        )
      ).app
      if (share) app = (await mcas.setAppScope(app.appId, userId, "shared")) ?? app
    } catch (e) {
      throw new AppRequestError("INSTALL_FAILED", firstLine(e))
    }
    await this.deps.installed(workspaceId, app, mca)
    return app.appId
  }

  private async mark(request: AppRequestRecord, by: string, appId: string): Promise<void> {
    await this.requests.updateOne(this.openOne(request), {
      $set: { pressed: { by, appId, at: this.deps.now() }, updatedAt: this.deps.now() },
    })
  }

  /** "Not now". @spec PREQ-REQ-9 */
  async refuse(workspaceId: string, requestId: string, userId: string): Promise<AppRequestRecord> {
    const request = await this.openFor(workspaceId, requestId, userId)
    return this.close(request, { status: "refused", by: userId })
  }

  /** "Something else": the person's own words are the answer. @spec PREQ-REQ-9 */
  async say(
    workspaceId: string,
    requestId: string,
    userId: string,
    said: AppRequestWords,
  ): Promise<AppRequestRecord> {
    const request = await this.openFor(workspaceId, requestId, userId)
    const words = { ...said, text: said.text.trim() }
    if (!words.text && !words.files.length)
      throw new AppRequestError("INVALID_REQUEST", "Say something, or attach a file")
    return this.close(request, { status: "said", by: userId, said: words })
  }

  private async close(
    request: AppRequestRecord,
    how: Pick<AppRequestRecord, "status" | "by"> & { said?: AppRequestWords },
  ): Promise<AppRequestRecord> {
    const at = this.deps.now()
    const closed = await this.requests.findOneAndUpdate(
      this.openOne(request),
      { $set: { ...how, undelivered: true, resolvedAt: at, updatedAt: at, busyUntil: at } },
      { returnDocument: "after", projection: { _id: 0 } },
    )
    if (!closed) throw new AppRequestError("CLOSED", "This is already answered")
    const answered = closed as AppRequestRecord
    this.changed(answered)
    await this.quietly(answered, () => this.deliver(answered))
    return answered
  }

  // -------------------------------------------------------------------------
  // Going on
  // -------------------------------------------------------------------------

  /**
   * Look at the app again: give the access the person agreed to, close the
   * request when every agent can use it, and pass it to who can answer now.
   * @spec PREQ-REQ-5, PREQ-REQ-7, PREQ-REQ-8, PREQ-REQ-9
   */
  async refresh(requestId: string, workspaceId: string): Promise<void> {
    const request = await this.requests.findOne(
      workspaceFilter<AppRequestRecord>(workspaceId, {
        requestId,
        status: "open",
        busyUntil: { $lte: this.deps.now() },
      }),
      { projection: { _id: 0 } },
    )
    if (!request) return
    let look = await this.lookAt(request)
    if (await this.giveAccess(request, look)) look = await this.lookAt(request)
    if (!look.step) {
      await this.close(request, {
        status: "done",
        by: request.pressed?.by ?? request.userId,
      }).catch((e) => {
        if (!(e instanceof AppRequestError)) throw e
      })
      return
    }
    if (await this.passOn(request, look)) return
    const { kind } = look.step
    if (kind === request.step && look.connects === request.connects) return
    await this.requests.updateOne(this.openOne(request), {
      $set: { step: kind, connects: look.connects, updatedAt: this.deps.now() },
    })
    this.changed(request)
  }

  /** The app the person chose is connected: whoever had asked by then gets it. */
  private async giveAccess(request: AppRequestRecord, look: Look): Promise<boolean> {
    const { pressed, workspaceId } = request
    if (!pressed || look.step?.kind !== "access") return false
    if (!look.step.accounts.some((a) => a.appId === pressed.appId)) return false
    if (!(await this.deps.canWrite(workspaceId, pressed.by))) return false
    const agreed = look.pending.filter((a) => a.at <= pressed.at)
    for (const { agentId } of agreed)
      await this.deps.mcas.grantAccess({ agentId, appId: pressed.appId, grantedBy: pressed.by })
    return agreed.length > 0
  }

  /** The agents whose request now waits for somebody else go to that person's. @spec PREQ-REQ-5 */
  private async passOn(request: AppRequestRecord, look: Look): Promise<boolean> {
    const { userId, workspaceId, mcaId, appName, onlyAppId } = request
    const moving = look.pending.filter((a) => this.answererOf(look, a) !== userId)
    if (!moving.length) return false
    for (const asker of moving) {
      const left = await this.requests.findOneAndUpdate(
        { ...this.openOne(request), "askers.channelId": asker.channelId } as Filter<AppRequestRecord>,
        {
          $pull: { askers: { channelId: asker.channelId } },
          $set: { updatedAt: this.deps.now() },
        } as UpdateFilter<AppRequestRecord>,
        { returnDocument: "after" },
      )
      if (!left) continue
      // Empty, it would be a request of nobody; what its agent was given still finds the new one.
      if (!left.askers.length) await this.requests.deleteOne({ _id: left._id })
      const to = await this.join(
        { workspaceId, mcaId, appName, onlyAppId },
        this.answererOf(look, asker),
        asker,
        look,
      )
      this.changed(to.request)
    }
    this.changed(request)
    return true
  }

  /** The credentials of an app were saved, whatever the way. @spec PREQ-REQ-8 */
  async appChanged(appId: string): Promise<void> {
    // Most writes are token refreshes that nobody waits for.
    const app = await collection<App>(this.db, COLLECTIONS.apps).findOne({ appId })
    if (!app) return
    const waiting = await this.requests
      .find(workspaceFilter(app.ownerId, { mcaId: app.mcaId, status: "open" }))
      .toArray()
    for (const r of waiting) await this.refresh(r.requestId, r.workspaceId)
  }

  /** What changed without saying so, and the answers that have not reached their agents. */
  async sweep(): Promise<void> {
    const open = await this.requests.find({ status: "open" }).toArray()
    for (const r of open) await this.quietly(r, () => this.refresh(r.requestId, r.workspaceId))
    const closed = await this.requests
      .find({ undelivered: true, busyUntil: { $lte: this.deps.now() } })
      .sort({ resolvedAt: 1 })
      .toArray()
    for (const r of closed) await this.quietly(r, () => this.deliver(r))
  }

  private async quietly(r: AppRequestRecord, run: () => Promise<void>): Promise<void> {
    try {
      await run()
    } catch (e) {
      console.error(`[app-requests] could not go on with ${r.requestId}:`, e)
    }
  }

  /**
   * Each agent is told once. One whose task still waits for another answer is
   * told when that one comes.
   */
  private async deliver(request: AppRequestRecord): Promise<void> {
    const { workspaceId, requestId } = request
    const one = workspaceFilter<AppRequestRecord>(workspaceId, { requestId })
    const now = this.deps.now()
    const claimed = await this.requests.findOneAndUpdate(
      { ...one, undelivered: true, busyUntil: { $lte: now } },
      { $set: { busyUntil: new Date(now.getTime() + BUSY_MS) } },
      { returnDocument: "after", projection: { _id: 0 } },
    )
    if (!claimed) return
    let left = false
    try {
      for (const asker of claimed.askers.filter((a) => !a.told)) {
        if (asker.nodeId && (await this.deps.taskWaits(workspaceId, asker.nodeId))) {
          left = true
          continue
        }
        try {
          await this.deps.deliver(claimed as AppRequestRecord, asker)
        } catch (e) {
          // Its conversation is gone: there is nobody to tell.
          if (!missingTarget(e)) throw e
        }
        await this.requests.updateOne(
          { ...one, "askers.channelId": asker.channelId } as Filter<AppRequestRecord>,
          { $set: { "askers.$.told": true } } as UpdateFilter<AppRequestRecord>,
        )
      }
    } catch (e) {
      left = true
      throw e
    } finally {
      await this.requests.updateOne(one, {
        $set: { busyUntil: this.deps.now(), ...(left ? {} : { undelivered: false }) },
      })
    }
  }

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  /**
   * The request a conversation shows. It may be another one by now, if it
   * passed to somebody else. @spec PREQ-REQ-6
   */
  async get(workspaceId: string, requestId: string, userId: string): Promise<AppRequestRecord> {
    const request =
      (await this.find(workspaceId, { "askers.asked": requestId } as Filter<AppRequestRecord>)) ??
      (await this.require(workspaceId, requestId))
    if (request.userId === userId) return request
    for (const { channelId } of request.askers)
      if (await this.deps.canAccessChannel(channelId, userId)) return request
    throw new AppRequestError("ACCESS_DENIED", "This request is for another person")
  }

  /** The open requests this person can answer. @spec PREQ-REQ-5, PREQ-REQ-10 */
  async waitingFor(workspaceId: string, userId: string): Promise<AppRequestRecord[]> {
    return this.requests
      .find(workspaceFilter<AppRequestRecord>(workspaceId, { userId, status: "open" }))
      .sort({ createdAt: 1 })
      .toArray()
  }

  /** The open requests of these conversations. @spec PREQ-REQ-6 */
  async inChannels(channelIds: string[]): Promise<AppRequestRecord[]> {
    return this.requests
      .find({ status: "open", "askers.channelId": { $in: channelIds } } as Filter<AppRequestRecord>)
      .sort({ createdAt: 1 })
      .toArray()
  }

  /** The open requests a task waits for, of those the person may see. @spec PREQ-REQ-6 */
  async ofTask(workspaceId: string, nodeId: string, userId: string): Promise<AppRequestRecord[]> {
    const open = await this.requests
      .find(
        workspaceFilter<AppRequestRecord>(workspaceId, {
          status: "open",
          "askers.nodeId": nodeId,
        } as Filter<AppRequestRecord>),
      )
      .toArray()
    const seen = await Promise.all(
      open.map((r) => this.get(workspaceId, r.requestId, userId).catch(() => null)),
    )
    return seen.filter((r) => r !== null)
  }

  /** @spec PREQ-REQ-6 */
  async card(request: AppRequestRecord, userId: string): Promise<AppRequestCard> {
    const { workspaceId } = request
    const open = request.status === "open"
    const mine = request.userId === userId
    const [workspace, look, agents, visible] = await Promise.all([
      collection(this.db, COLLECTIONS.workspaces).findOne(
        { workspaceId },
        { projection: { name: 1 } },
      ),
      open ? this.lookAt(request) : null,
      this.agentsOf(request.askers.map((a) => a.agentId)),
      Promise.all(request.askers.map((a) => this.deps.canAccessChannel(a.channelId, userId))),
    ])
    return {
      requestId: request.requestId,
      workspaceId,
      workspaceName: String(workspace?.name ?? ""),
      app: { mcaId: request.mcaId, name: request.appName },
      status: request.status,
      step: look?.step ?? null,
      asked: { step: look?.step?.kind ?? request.step, connects: look?.connects ?? request.connects },
      halfDone: open && request.pressed !== null && look?.step?.kind === "connect",
      sharesAccount: look?.sharesAccount ?? false,
      askers: request.askers
        .map((a, i) => ({
          agent: agents.get(a.agentId) as WaitingAgent,
          reason: a.reason,
          origin: !visible[i]
            ? null
            : a.nodeId
              ? ({ kind: "task", nodeId: a.nodeId } as const)
              : ({ kind: "conversation", channelId: a.channelId } as const),
        }))
        // What was asked in a conversation is for who answers and who can open it.
        .filter((_, i) => mine || visible[i]),
      mine,
      canAnswer: open && mine,
      said: request.said?.text ?? null,
      createdAt: request.createdAt.getTime(),
      resolvedAt: request.resolvedAt?.getTime() ?? null,
    }
  }

  async agentsOf(ids: string[]): Promise<Map<string, WaitingAgent>> {
    const agents = await collection(this.db, COLLECTIONS.agents)
      .find({ agentId: { $in: ids } })
      .toArray()
    const found = new Map(agents.map((a) => [String(a.agentId), a]))
    return new Map(
      ids.map((id) => {
        const a = found.get(id)
        return [
          id,
          {
            agentId: id,
            name: String(a?.fullName || a?.name || ""),
            role: a?.role ?? null,
            avatarUrl: buildAvatarUrl(a?.avatarUrl) ?? null,
          },
        ]
      }),
    )
  }

  // -------------------------------------------------------------------------

  private openOne(r: Pick<AppRequestRecord, "workspaceId" | "requestId">) {
    return workspaceFilter<AppRequestRecord>(r.workspaceId, {
      requestId: r.requestId,
      status: "open",
    })
  }

  private async find(workspaceId: string, filter: Filter<AppRequestRecord>) {
    return (await this.requests.findOne(workspaceFilter(workspaceId, filter), {
      projection: { _id: 0 },
    })) as AppRequestRecord | null
  }

  private async require(workspaceId: string, requestId: string): Promise<AppRequestRecord> {
    const request = await this.find(workspaceId, { requestId })
    if (!request) throw new AppRequestError("NOT_FOUND", "This request does not exist")
    return request
  }

  /** @spec PREQ-REQ-5 */
  async openFor(
    workspaceId: string,
    requestId: string,
    userId: string,
  ): Promise<AppRequestRecord> {
    const request = await this.require(workspaceId, requestId)
    if (request.userId !== userId)
      throw new AppRequestError("ACCESS_DENIED", "This request is for another person")
    if (request.status !== "open") throw new AppRequestError("CLOSED", "This is already answered")
    return request
  }

  private async writeOrFail(workspaceId: string, userId: string): Promise<void> {
    if (!(await this.deps.canWrite(workspaceId, userId)))
      throw new AppRequestError("NO_WRITE_ACCESS", "You cannot change the apps of this workspace")
  }

  /** Two presses at once install one app. */
  private async claim(request: AppRequestRecord): Promise<AppRequestRecord> {
    const now = this.deps.now()
    const claimed = await this.requests.findOneAndUpdate(
      { ...this.openOne(request), busyUntil: { $lte: now } },
      { $set: { busyUntil: new Date(now.getTime() + BUSY_MS) } },
      { returnDocument: "after", projection: { _id: 0 } },
    )
    if (!claimed) throw new AppRequestError("BUSY", "It is already being done")
    return claimed as AppRequestRecord
  }

  private async release(request: AppRequestRecord): Promise<void> {
    await this.requests.updateOne(this.openOne(request), {
      $set: { busyUntil: this.deps.now() },
    })
  }

  private changed(request: AppRequestRecord): void {
    this.deps.broadcast(request.workspaceId, {
      type: "app-request.changed",
      workspaceId: request.workspaceId,
      requestId: request.requestId,
      asked: request.askers.map((a) => a.asked),
    })
    for (const { channelId } of request.askers) this.deps.changedIn(channelId)
  }
}
