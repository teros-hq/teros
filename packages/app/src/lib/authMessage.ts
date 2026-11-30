import i18n from "i18next"
import { CLOUD_AUTH_MESSAGES } from "../cloud/AuthExtras"

const TELEGRAM_EN =
  "This app connects through the agent. Ask it in the chat to link your Telegram account: it asks for your phone number, sends a verification code to your Telegram and you type it in the chat (if you have 2FA on, it also asks for the password). You can also ask it to check the connection or to disconnect the account."
const PATTERNS: Array<{ re: RegExp; key: string; param?: string }> = [
  { re: /^App funcional con la credencial compartida — configura tu propia API key para usar tu cuenta$/, key: "apps.authStatus.sharedCredential" },
  { re: /^Faltan secrets del usuario: (.+)$/, key: "apps.authStatus.missingUserSecrets", param: "names" },
  { re: /^Reconecta tu cuenta de GitHub para que las acciones aparezcan firmadas con tu identidad$/, key: "apps.authStatus.githubReconnect" },
  { re: /^Instala la Teros App en GitHub$/, key: "apps.authStatus.installGithubApp" },
  { re: /^Conectar cuenta de (.+)$/, key: "apps.authStatus.connectProvider", param: "provider" },
  { re: /^Configurar credenciales$/, key: "apps.authStatus.configureCredentials" },
]

export function localizeAuthMessage(message: string): string
export function localizeAuthMessage(message: string | null | undefined): string | null | undefined
export function localizeAuthMessage(message: string | null | undefined): string | null | undefined {
  if (!message) return message
  if (message === TELEGRAM_EN) return i18n.t("apps.authStatus.telegramInstructions")
  const cloud = CLOUD_AUTH_MESSAGES.find((c) => c.text === message)
  if (cloud) return i18n.t(cloud.key)
  for (const p of PATTERNS) {
    const m = p.re.exec(message)
    if (m) return i18n.t(p.key, p.param ? { [p.param]: m[1] } : undefined)
  }
  return message
}
