/**
 * Chat composer (InputComposer.web.tsx) — the FIRST UI-interaction spec of the suite.
 * What only a real browser can validate: typing in the native textarea, Enter-to-send,
 * drafts that survive a reload (keyed by channelId), and the native file chooser.
 *
 * Carril: data setup via window.teros (create/rename/open channel); the composer itself
 * is driven through the real UI. Selectors are stable testIDs added to the composer
 * (composer-input / composer-attach / composer-send; send is always rendered since the DS
 * TerosButton, ca7d76443/82e02b92e — "offered" = enabled, "not offered" = disabled) — RN-Web buttons are icon-only
 * <button class="is_Button"> with no text/aria, so testID is the robust anchor.
 */
import { join } from "node:path"
import { expect, test } from "../fixtures"
import { NO_MODEL_ON_SELF_HOSTED } from "../helpers/config"
import { composer, composerInput, openChat } from "../helpers/dom"
import { evalTeros, getPrimaryIds } from "../helpers/teros"

const FIXTURE = join(__dirname, "../fixtures/sample.txt")
const FIXTURE2 = join(__dirname, "../fixtures/sample2.txt")

test.describe("composer @composer", () => {
  test("escribir y enviar con Enter → el mensaje aparece en el chat @llm", async ({
    terosPage,
  }) => {
    test.setTimeout(60_000)
    const { agentId, privateWorkspaceId } = await getPrimaryIds(terosPage)
    const channelId = await openChat(
      terosPage,
      agentId as string,
      privateWorkspaceId as string,
      `PWsend${Date.now()}`,
    )

    // FIXED text (no Date.now()): the channel is fresh, so uniqueness for
    // the UI is already there; and the @llm replay hashes the message text → it must be
    // deterministic to match the cassette. TER-563.
    const msg = "PW PING"
    const input = composerInput(terosPage, channelId)
    await input.fill(msg)
    // send button surfaces once there's content (rightButton = send when hasInputContent)
    await expect(composer(terosPage, channelId).getByTestId("composer-send")).toBeEnabled()
    await input.press("Enter")

    // the user's message bubble renders in the chat, and the composer clears
    await expect(input).toHaveValue("", { timeout: 10_000 })
    await expect(terosPage.getByText(msg, { exact: false })).toBeVisible({ timeout: 10_000 })

    // it really went through the WS (not just an optimistic bubble)
    const sent = await evalTeros(
      terosPage,
      ({ cid, msg }) =>
        window.teros.channel
          .getMessages(cid)
          .then((r) =>
            (r.messages || []).some((m) => m.role === "user" && m.content?.text === msg),
          ),
      { cid: channelId, msg },
    )
    expect(sent, "el mensaje del usuario está persistido en el canal").toBe(true)

    await evalTeros(terosPage, (cid) => window.teros.channel.close(cid).then(() => null), channelId)
  })

  test("el borrador persiste al recargar (indexado por channelId)", async ({ terosPage }) => {
    test.setTimeout(60_000)
    const { agentId, privateWorkspaceId } = await getPrimaryIds(terosPage)
    const label = `PWdraft${Date.now()}`
    const channelId = await openChat(
      terosPage,
      agentId as string,
      privateWorkspaceId as string,
      label,
    )

    const draft = `borrador ${Date.now()}`
    await composerInput(terosPage, channelId).fill(draft)
    await terosPage.waitForTimeout(900) // debounced save (500ms)

    await terosPage.reload({ waitUntil: "networkidle" })
    await terosPage.waitForTimeout(2500)
    // The tiling state usually restores the chat window (there is no /chat URL to check
    // since 24b6ab36b); focusing it via the sidebar is harmless either way.
    await terosPage
      .getByText(label, { exact: false })
      .first()
      .click({ timeout: 10_000 })
      .catch(() => null)
    const input = composerInput(terosPage, channelId)
    await input.waitFor({ state: "visible", timeout: 15_000 })
    await expect(input, "el borrador se restauró tras recargar").toHaveValue(draft, {
      timeout: 10_000,
    })

    // clean up the draft so it doesn't leak into later runs
    await input.fill("")
    await terosPage.waitForTimeout(700)
    await evalTeros(terosPage, (cid) => window.teros.channel.close(cid).then(() => null), channelId)
  })

  test("el borrador NO se arrastra entre canales", async ({ terosPage }) => {
    test.setTimeout(60_000)
    const { agentId, privateWorkspaceId } = await getPrimaryIds(terosPage)
    const aid = agentId as string
    const wid = privateWorkspaceId as string

    const chA = await openChat(terosPage, aid, wid, `PWxA${Date.now()}`)
    await composerInput(terosPage, chA).fill(`solo en A ${Date.now()}`)
    await terosPage.waitForTimeout(900)

    const chB = await openChat(terosPage, aid, wid, `PWxB${Date.now()}`)
    await expect(
      composerInput(terosPage, chB),
      "el canal B arranca con el composer vacío",
    ).toHaveValue("")

    // cleanup both
    await composerInput(terosPage, chB).fill("")
    await evalTeros(
      terosPage,
      async ({ a, b }) => {
        await window.teros.channel.close(a).catch(() => null)
        await window.teros.channel.close(b).catch(() => null)
      },
      { a: chA, b: chB },
    )
  })

  test("adjuntar un archivo con el file chooser nativo", async ({ terosPage }) => {
    test.setTimeout(60_000)
    const { agentId, privateWorkspaceId } = await getPrimaryIds(terosPage)
    const channelId = await openChat(
      terosPage,
      agentId as string,
      privateWorkspaceId as string,
      `PWfile${Date.now()}`,
    )

    const [chooser] = await Promise.all([
      terosPage.waitForEvent("filechooser"),
      composer(terosPage, channelId).getByTestId("composer-attach").click(),
    ])
    await chooser.setFiles(FIXTURE)

    // the attachment chip renders the filename, and send surfaces (hasFileAttachment)
    await expect(terosPage.getByText("sample.txt", { exact: false })).toBeVisible({
      timeout: 10_000,
    })
    await expect(composer(terosPage, channelId).getByTestId("composer-send")).toBeEnabled()

    await evalTeros(terosPage, (cid) => window.teros.channel.close(cid).then(() => null), channelId)
  })

  // ── Corner cases (where the bugs live) ──────────────────────────────────────

  test("texto en blanco no envía ni ofrece Send", async ({ terosPage }) => {
    test.setTimeout(60_000)
    const { agentId, privateWorkspaceId } = await getPrimaryIds(terosPage)
    const channelId = await openChat(
      terosPage,
      agentId as string,
      privateWorkspaceId as string,
      `PWblank${Date.now()}`,
    )
    const input = composerInput(terosPage, channelId)
    await input.fill("   ") // spaces only → hasText=false (trim)

    // send is not offered: it stays disabled (hasInputContent = trim-based)
    await expect(composer(terosPage, channelId).getByTestId("composer-send")).toBeDisabled()
    await input.press("Enter")

    // nothing was sent to the channel
    await terosPage.waitForTimeout(1500)
    const userMsgs = await evalTeros(
      terosPage,
      (cid) =>
        window.teros.channel
          .getMessages(cid)
          .then((r) => (r.messages || []).filter((m) => m.role === "user").length),
      channelId,
    )
    expect(userMsgs, "un texto en blanco no debe enviarse").toBe(0)

    await evalTeros(terosPage, (cid) => window.teros.channel.close(cid).then(() => null), channelId)
  })

  test("Shift+Enter inserta salto de línea y NO envía", async ({ terosPage }) => {
    test.setTimeout(60_000)
    const { agentId, privateWorkspaceId } = await getPrimaryIds(terosPage)
    const channelId = await openChat(
      terosPage,
      agentId as string,
      privateWorkspaceId as string,
      `PWshift${Date.now()}`,
    )
    const input = composerInput(terosPage, channelId)
    await input.fill("linea uno")
    await input.press("Shift+Enter")
    await input.type("linea dos")

    // the composer keeps the multiline text (it was not cleared) and did NOT send
    await expect(input).toHaveValue("linea uno\nlinea dos")
    await terosPage.waitForTimeout(1200)
    const userMsgs = await evalTeros(
      terosPage,
      (cid) =>
        window.teros.channel
          .getMessages(cid)
          .then((r) => (r.messages || []).filter((m) => m.role === "user").length),
      channelId,
    )
    expect(userMsgs, "Shift+Enter no debe enviar el mensaje").toBe(0)

    // clear the draft the text left behind
    await input.fill("")
    await terosPage.waitForTimeout(700)
    await evalTeros(terosPage, (cid) => window.teros.channel.close(cid).then(() => null), channelId)
  })

  test("el borrador se limpia al enviar (no reaparece al recargar) @llm", async ({ terosPage }) => {
    test.setTimeout(60_000)
    const { agentId, privateWorkspaceId } = await getPrimaryIds(terosPage)
    const label = `PWsent${Date.now()}`
    const channelId = await openChat(
      terosPage,
      agentId as string,
      privateWorkspaceId as string,
      label,
    )
    const input = composerInput(terosPage, channelId)
    await input.fill("enviar y olvidar") // fixed text for the @llm replay (TER-563)
    await terosPage.waitForTimeout(900) // the draft persists (debounce)
    await input.press("Enter")
    await expect(input).toHaveValue("", { timeout: 10_000 }) // sent → composer empty

    await terosPage.reload({ waitUntil: "networkidle" })
    await terosPage.waitForTimeout(2500)
    // The tiling state usually restores the chat window (there is no /chat URL to check
    // since 24b6ab36b); focusing it via the sidebar is harmless either way.
    await terosPage
      .getByText(label, { exact: false })
      .first()
      .click({ timeout: 10_000 })
      .catch(() => null)
    const input2 = composerInput(terosPage, channelId)
    await input2.waitFor({ state: "visible", timeout: 15_000 })
    // the draft must NOT come back: it was removed from storage on send
    await expect(input2, "el borrador enviado no reaparece tras recargar").toHaveValue("")

    await evalTeros(terosPage, (cid) => window.teros.channel.close(cid).then(() => null), channelId)
  })

  test("con un turno en curso aparece Stop y permite cortar @llm", async ({
    terosPage,
    edition,
  }) => {
    test.skip(edition === "self-hosted", NO_MODEL_ON_SELF_HOSTED)
    test.setTimeout(60_000)
    const { agentId, privateWorkspaceId } = await getPrimaryIds(terosPage)
    const channelId = await openChat(
      terosPage,
      agentId as string,
      privateWorkspaceId as string,
      `PWstop${Date.now()}`,
    )
    const input = composerInput(terosPage, channelId)
    await input.fill("Cuenta del 1 al 40 despacio, un número por línea.")
    await input.press("Enter")

    // while the agent generates, the StopButton (aria-label, lib/i18n src/locales) is visible
    const stop = terosPage.getByLabel(/stop agent response|detener respuesta del agente/i)
    await expect(stop, "aparece Stop durante la generación").toBeVisible({ timeout: 15_000 })

    // cutting (soft stop) → the turn ends and Stop disappears
    await stop.click()
    await expect(stop, "tras cortar, Stop desaparece").toBeHidden({ timeout: 20_000 })

    await evalTeros(terosPage, (cid) => window.teros.channel.close(cid).then(() => null), channelId)
  })

  test("enviar un mensaje con un archivo adjunto @llm", async ({ terosPage }) => {
    test.setTimeout(60_000)
    const { agentId, privateWorkspaceId } = await getPrimaryIds(terosPage)
    const channelId = await openChat(
      terosPage,
      agentId as string,
      privateWorkspaceId as string,
      `PWfilesend${Date.now()}`,
    )
    const [chooser] = await Promise.all([
      terosPage.waitForEvent("filechooser"),
      composer(terosPage, channelId).getByTestId("composer-attach").click(),
    ])
    await chooser.setFiles(FIXTURE)
    await expect(composer(terosPage, channelId).getByTestId("composer-send")).toBeEnabled({ timeout: 10_000 })

    // send with the attachment → upload + onSend; the composer clears (send disabled)
    await composer(terosPage, channelId).getByTestId("composer-send").click()
    await expect(
      composer(terosPage, channelId).getByTestId("composer-send"),
      "el composer se vacía tras enviar",
    ).toBeDisabled({ timeout: 20_000 })

    // the user's message was persisted in the channel
    const userMsgs = await evalTeros(
      terosPage,
      (cid) =>
        window.teros.channel
          .getMessages(cid)
          .then((r) => (r.messages || []).filter((m) => m.role === "user").length),
      channelId,
    )
    expect(userMsgs, "se envió un mensaje con el archivo adjunto").toBeGreaterThan(0)

    await evalTeros(terosPage, (cid) => window.teros.channel.close(cid).then(() => null), channelId)
  })

  test("quitar un adjunto con la X lo elimina del composer", async ({ terosPage }) => {
    test.setTimeout(60_000)
    const { agentId, privateWorkspaceId } = await getPrimaryIds(terosPage)
    const channelId = await openChat(
      terosPage,
      agentId as string,
      privateWorkspaceId as string,
      `PWrm${Date.now()}`,
    )
    const [chooser] = await Promise.all([
      terosPage.waitForEvent("filechooser"),
      composer(terosPage, channelId).getByTestId("composer-attach").click(),
    ])
    await chooser.setFiles(FIXTURE)
    await expect(terosPage.getByTestId("composer-attach-chip")).toHaveCount(1)
    await expect(composer(terosPage, channelId).getByTestId("composer-send")).toBeEnabled()

    // remove the attachment → the chip disappears and send is disabled (no content)
    await terosPage.getByTestId("composer-attach-remove").first().click()
    await expect(terosPage.getByTestId("composer-attach-chip")).toHaveCount(0)
    await expect(composer(terosPage, channelId).getByTestId("composer-send")).toBeDisabled()

    await evalTeros(terosPage, (cid) => window.teros.channel.close(cid).then(() => null), channelId)
  })

  test("adjuntar varios archivos muestra un chip por archivo", async ({ terosPage }) => {
    test.setTimeout(60_000)
    const { agentId, privateWorkspaceId } = await getPrimaryIds(terosPage)
    const channelId = await openChat(
      terosPage,
      agentId as string,
      privateWorkspaceId as string,
      `PWmulti${Date.now()}`,
    )
    const [chooser] = await Promise.all([
      terosPage.waitForEvent("filechooser"),
      composer(terosPage, channelId).getByTestId("composer-attach").click(),
    ])
    await chooser.setFiles([FIXTURE, FIXTURE2])
    await expect(terosPage.getByTestId("composer-attach-chip")).toHaveCount(2)
    await expect(terosPage.getByText("sample.txt", { exact: false })).toBeVisible()
    await expect(terosPage.getByText("sample2.txt", { exact: false })).toBeVisible()

    await evalTeros(terosPage, (cid) => window.teros.channel.close(cid).then(() => null), channelId)
  })

  test("rechaza un archivo ejecutable (validación de tipo)", async ({ terosPage }) => {
    test.setTimeout(60_000)
    const { agentId, privateWorkspaceId } = await getPrimaryIds(terosPage)
    const channelId = await openChat(
      terosPage,
      agentId as string,
      privateWorkspaceId as string,
      `PWbadtype${Date.now()}`,
    )
    const [chooser] = await Promise.all([
      terosPage.waitForEvent("filechooser"),
      composer(terosPage, channelId).getByTestId("composer-attach").click(),
    ])
    // MIME in validateFile's blacklist (application/x-msdownload)
    await chooser.setFiles({
      name: "evil.exe",
      mimeType: "application/x-msdownload",
      buffer: Buffer.from("MZ fake exe"),
    })

    // the validation rejects it: NO chip is added…
    await expect(terosPage.getByTestId("composer-attach-chip")).toHaveCount(0)
    // …and the error is shown (it used to be a silent rejection: the message lived inside
    // `{hasFileAttachment && …}` and did not render with 0 valid files).
    await expect(terosPage.getByText(/file type not allowed/i)).toBeVisible({ timeout: 10_000 })

    await evalTeros(terosPage, (cid) => window.teros.channel.close(cid).then(() => null), channelId)
  })

  test("grabar un audio con el micrófono (fake mic)", async ({ terosPage, edition }) => {
    test.setTimeout(60_000)
    const { agentId, privateWorkspaceId } = await getPrimaryIds(terosPage)
    const channelId = await openChat(
      terosPage,
      agentId as string,
      privateWorkspaceId as string,
      `PWvoice${Date.now()}`,
    )

    // with no content, the primary button is the mic
    await expect(composer(terosPage, channelId).getByTestId("composer-mic")).toBeVisible()
    if (edition === "self-hosted") {
      await expect(composer(terosPage, channelId).getByTestId("composer-mic")).toBeDisabled()
      await expect(composer(terosPage, channelId).getByTestId("composer-mic-reason")).toBeVisible()
      await evalTeros(
        terosPage,
        (cid) => window.teros.channel.close(cid).then(() => null),
        channelId,
      )
      return
    }
    await composer(terosPage, channelId).getByTestId("composer-mic").click()

    // it starts recording (getUserMedia with a fake device). Degradable: if the environment
    // does not expose a fake microphone, skip instead of failing.
    const started = await composer(terosPage, channelId)
      .getByTestId("composer-recording")
      .waitFor({ state: "visible", timeout: 8000 })
      .then(() => true)
      .catch(() => false)
    test.skip(!started, "getUserMedia/fake mic no disponible en el entorno")

    await terosPage.waitForTimeout(1200) // records for a moment
    // discard (X = first button on the recording bar) → back to idle (the mic reappears)
    await composer(terosPage, channelId).getByTestId("composer-recording").getByRole("button").first().click()
    await expect(composer(terosPage, channelId).getByTestId("composer-mic")).toBeVisible({ timeout: 8000 })

    await evalTeros(terosPage, (cid) => window.teros.channel.close(cid).then(() => null), channelId)
  })

  test("el composer se deshabilita al perder la conexión", async ({ terosPage }) => {
    test.setTimeout(60_000)
    const { agentId, privateWorkspaceId } = await getPrimaryIds(terosPage)
    const channelId = await openChat(
      terosPage,
      agentId as string,
      privateWorkspaceId as string,
      `PWconn${Date.now()}`,
    )
    const input = composerInput(terosPage, channelId)
    await input.fill("mensaje sin conexión")
    await expect(composer(terosPage, channelId).getByTestId("composer-send")).toBeEnabled()

    // Let the layout write land first: PersistedDriver debounces desktop-state.save
    // by 1500ms and a save that fires while disconnected is lost; on reconnect
    // load() refills the cache from the server and restoreFromStorage() would
    // bring back a layout WITHOUT this chat window (seen in CI run 41804272203).
    await terosPage.waitForTimeout(2500)

    // disconnect the WS (manual, without auto-reconnect). Save the url to reconnect.
    const wsUrl = await terosPage.evaluate(() => {
      const url = window.teros.transport?.url ?? null
      window.teros.disconnect()
      return url
    })

    // the composer is disabled while offline (guard: do not send messages that would be lost)
    // Not editable = disabled OR readonly: since 2aaed3228 the textarea goes readOnly
    // (RN-web `editable={false}`) instead of carrying the `disabled` attribute.
    await expect(input, "el input se deshabilita sin conexión").not.toBeEditable({ timeout: 10_000 })

    // reconnect to restore the session, and the composer is re-enabled
    await terosPage.evaluate((url) => {
      if (url) window.teros.connect(url)
    }, wsUrl)
    await expect(input, "tras reconectar, el composer se rehabilita").toBeEditable({
      timeout: 15_000,
    })

    await evalTeros(terosPage, (cid) => window.teros.channel.close(cid).then(() => null), channelId)
  })
})
