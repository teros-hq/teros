import { expect, type Locator, type Page } from "@playwright/test"
import { evalTeros } from "./teros"

/**
 * Opens the person's menu at the bottom of the navbar (Profile, Providers and, for admins,
 * the Administration group). No-op when it is already open.
 */
export async function openUserMenu(page: Page): Promise<Locator> {
  const menu = page.getByTestId("user-menu")
  if (!(await menu.isVisible())) {
    await page.getByTestId("navbar-user").click({ timeout: 10_000 })
    await menu.waitFor({ state: "visible", timeout: 5_000 })
  }
  return menu
}

/**
 * Opens a tiling window via its entry in the person's menu (the entries carry stable
 * testIDs: `user-menu-*`, and `nav-billing-*` for the cloud ones). Clicks the entry, then
 * waits for a content anchor of the opened window.
 */
export async function openViaUserMenu(
  page: Page,
  itemTestId: string,
  waitForTestId: string,
): Promise<void> {
  const menu = await openUserMenu(page)
  await menu.getByTestId(itemTestId).click({ timeout: 10_000 })
  await page.getByTestId(waitForTestId).filter({ visible: true }).first().waitFor({ state: "visible", timeout: 15_000 })
}

/**
 * Creates a channel, names it, opens it via its navbar row and waits
 * for the composer. The deep-link goto doesn't work (the app restores tiling state), the
 * navbar click does. Returns channelId.
 */
export async function openChat(
  page: Page,
  agentId: string,
  workspaceId: string,
  label: string,
): Promise<string> {
  const channelId = await evalTeros(
    page,
    async ({ aid, wid, label }) => {
      const r = await window.teros.channel.create({ agentId: aid, workspaceId: wid })
      await window.teros.channel.rename(r.channelId, label)
      return r.channelId
    },
    { aid: agentId, wid: workspaceId, label },
  )
  await page.waitForTimeout(2000) // let the sidebar receive the realtime channel
  // The Conversations widget of the navbar (a factory pin, seeded by seed.mjs) lists it.
  await page.getByTestId(`nav-conversation-${channelId}`).click({ timeout: 10_000 })
  // No `/chat/<id>` URL anymore (24b6ab36b: the tiling shell owns window state, the URL
  // stays /workspace/<id>). The opened window is titled with the channel's title (= label),
  // so it shows up a second time — sidebar entry + window tab/header.
  await expect
    .poll(() => page.getByText(label, { exact: false }).count(), {
      message: `chat window for ${channelId} opened (label also in the window title)`,
      timeout: 10_000,
    })
    .toBeGreaterThanOrEqual(2)
  await composerInput(page, channelId).waitFor({ state: "visible", timeout: 10_000 })
  return channelId
}

/**
 * The composer of ONE chat window. Preview tabs pin on write (docs/specs/ui/preview-tabs.md),
 * so after a spec types in a chat the next openChat lands in a fresh tab beside it and
 * `getByTestId("composer-input")` resolves to two textareas (strict-mode violation). The
 * composer root carries `data-channel-id` (InputComposer.web.tsx) — scope every
 * composer-* control by it.
 */
/** The whole chat window of ONE channel (ChatView root) — scope in-chat widgets by it. */
export function chat(page: Page, channelId: string): Locator {
  return page.locator(`[data-testid="chat-view"][data-channel-id="${channelId}"]`)
}

export function composer(page: Page, channelId: string): Locator {
  return page.locator(`[data-testid="composer-root"][data-channel-id="${channelId}"]`)
}

export function composerInput(page: Page, channelId: string): Locator {
  return composer(page, channelId).getByTestId("composer-input")
}

/** Waits for a toast of a given semantic type (testID `toast-<type>`) to appear. */
export async function expectToast(
  page: Page,
  type: "success" | "warning" | "error" | "info",
  timeout = 10_000,
): Promise<void> {
  await expect(page.getByTestId(`toast-${type}`).first()).toBeVisible({ timeout })
}
