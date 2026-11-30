import { afterEach, describe, expect, it } from "vitest"
import i18n from "../i18n"
import { displayChannelName } from "./channelTitle"

afterEach(() => i18n.changeLanguage("en-US"))

describe("displayChannelName", () => {
  it("shows the backend's default chat names in the reader's language", async () => {
    await i18n.changeLanguage("en-US")
    expect(displayChannelName("Chat con Iria")).toBe("Chat with Iria")
    expect(displayChannelName("Nuevo chat")).toBe("New chat")
    await i18n.changeLanguage("es-ES")
    expect(displayChannelName("Chat con Iria")).toBe("Chat con Iria")
    expect(displayChannelName("Nuevo chat")).toBe("Nuevo chat")
  })

  it("leaves a name the person or the agent chose untouched", () => {
    expect(displayChannelName("Plan the launch")).toBe("Plan the launch")
    expect(displayChannelName("Chat conmigo")).toBe("Chat conmigo")
    expect(displayChannelName(undefined)).toBeUndefined()
  })
})
