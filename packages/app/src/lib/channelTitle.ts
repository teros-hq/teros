import i18n from "i18next"

const DEFAULT_AGENT_TITLE = /^Chat con (.+)$/
const DEFAULT_NEW_TITLE = /^Nuevo chat$/

export function displayChannelName(name: string): string
export function displayChannelName(name: string | null | undefined): string | null | undefined
export function displayChannelName(name: string | null | undefined): string | null | undefined {
  if (!name) return name
  if (DEFAULT_NEW_TITLE.test(name)) return i18n.t("conversation.newChat")
  const m = DEFAULT_AGENT_TITLE.exec(name)
  return m ? i18n.t("conversation.chatWith", { name: m[1] }) : name
}
