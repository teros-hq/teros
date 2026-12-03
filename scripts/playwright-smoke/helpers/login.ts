/**
 * Teros login flow + RN-Web gotchas — the SINGLE source (ported from lib.js).
 * Sign in with email → accept the terms (wizard step 1) → onboarding skip → navbar hydration.
 */
import type { Page } from "@playwright/test"
import { CONFIG, type Creds } from "./config"

export type { Creds }

export async function login(page: Page, creds: Creds, label = ""): Promise<void> {
  const tag = label ? `[${label}] ` : ""
  console.log(`${tag}login as ${creds.email}`)
  await page.goto(CONFIG.targetUrl, { waitUntil: "networkidle", timeout: 30000 })
  await page.waitForTimeout(1500)

  // Deterministic login: a fresh context shouldn't carry a session, but the dev app can
  // rehydrate a persisted one (possibly a different user). If we're not on /login, wipe
  // client state + cookies and reload so we always authenticate as `creds` — otherwise
  // the flow skips the form and fails on the absent email input.
  if (!page.url().includes("/login")) {
    await page.evaluate(() => {
      try {
        localStorage.clear()
        sessionStorage.clear()
      } catch {
        // storage may be inaccessible on the current origin; ignore
      }
    })
    await page.context().clearCookies()
    await page.goto(CONFIG.targetUrl, { waitUntil: "networkidle", timeout: 30000 })
    await page.waitForTimeout(1500)
  }

  if (page.url().includes("/login") && !page.url().includes("/login/email")) {
    await page.locator("text=Sign in with email").first().click()
    await page.waitForURL("**/login/email", { timeout: 5000 })
  }
  await page.waitForTimeout(400)

  await page.locator("input[type=email]").fill(creds.email)
  await page.locator("input[type=password]").fill(creds.password)
  await page.locator('button:has-text("Sign in")').first().click()
  await page.waitForTimeout(2500)

  // Terms are step 1 of the onboarding wizard (/login/welcome only redirects there). Accept
  // them in the UI, as every new user does: nothing gets past the wizard before that.
  const terms = page.getByTestId("welcome-terms")
  const onTerms = await terms
    .waitFor({ state: "visible", timeout: 5000 })
    .then(() => true)
    .catch(() => false)
  if (onTerms) {
    // Click the box, not the middle of the row: the label holds the Terms link.
    await terms.click({ position: { x: 9, y: 10 } })
    await page.getByTestId("step-footer-continue").click({ timeout: 5000 })
    // The step leaves once accept-terms is saved; reloading before that lands on it again.
    await page.getByTestId("onboarding-terms").waitFor({ state: "hidden", timeout: 10000 })
  }

  // The seeded users have onboarding completed, so the rest of the wizard is skipped by
  // re-hitting the root.
  if (page.url().includes("/login/onboarding")) {
    await page.goto(CONFIG.targetUrl, { waitUntil: "networkidle" })
    await page.waitForTimeout(1500)
  }

  await page.waitForFunction(() => !window.location.pathname.startsWith("/login"), null, {
    timeout: 20000,
  })
  await page.waitForTimeout(3000) // navbar hydration
  await dismissWhatsNew(page, 5000)
  console.log(`${tag}logged in @ ${page.url()}`)
}

/**
 * "What's New" changelog modal (5860fd71b): auto-opens once per user while there are
 * changelog entries newer than `user.lastChangelogSeen`, with a full-screen scrim that
 * swallows every click. Closing it persists `lastChangelogSeen` server-side (like a real
 * user would), so later sessions of the same user don't see it again. No-op if absent.
 */
export async function dismissWhatsNew(page: Page, waitMs = 0): Promise<void> {
  const modal = page.getByTestId("whats-new-modal")
  // It opens once the profile syncs → after login give it a moment to show up.
  const shown = await modal
    .waitFor({ state: "visible", timeout: Math.max(waitMs, 1) })
    .then(() => true)
    .catch(() => false)
  if (!shown) return
  // First button of the card = the close (x) icon, top-right.
  await modal.getByRole("button").first().click()
  await modal.waitFor({ state: "hidden", timeout: 5000 })
}
