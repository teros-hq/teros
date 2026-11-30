import { replaceControls } from "./snapshot"

export interface Relaunch {
  setup?: string
  wake?: string
  cwd: string
}

const SHELL_COMMANDS = new Set(["", "bash", "sh", "zsh", "fish", "dash", "-bash", "login"])

export interface ResumePlan {
  agent: string | null
  launch: string | null
  notRestored: string | null
  message: string
}

export function wakeCwdOf(
  relaunch: Relaunch | null | undefined,
  recordCwd: string | undefined,
  cwdOk: boolean,
): string {
  if (relaunch?.wake) return relaunch.cwd
  return recordCwd && cwdOk ? recordCwd : "/workspace"
}

export function resumePlan(r: {
  command: string
  foreground: string
  relaunch?: Relaunch | null
}): ResumePlan {
  const command = r.command.trim()
  if (SHELL_COMMANDS.has(command))
    return { agent: null, launch: null, notRestored: null, message: "Resumed after sleep." }
  if (r.relaunch?.wake)
    return {
      agent: command,
      launch: r.relaunch.wake,
      notRestored: null,
      message: `Resumed after sleep: ${command} was started again by the one that opened the session.`,
    }
  const what = (r.foreground || command).slice(0, 200)
  return {
    agent: null,
    launch: null,
    notRestored: what,
    message: `Resumed after sleep. "${what}" was running and was not restarted: start it again if you need it.`,
  }
}

function shq(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

export function resumeHistoryScript(file: string, history: string, cwd: string): string {
  const b64 = Buffer.from(history, "utf8").toString("base64").replace(/.{76}/g, "$&\n")
  return [
    `base64 -d > ${shq(file)} <<'TEROS_EOF'`,
    b64,
    "TEROS_EOF",
    `[ -d ${shq(cwd)} ] && echo cwd-ok`,
  ].join("\n")
}

export function resumeWindowCommand(file: string, notRestored: string | null): string {
  const marker = notRestored
    ? `— resumed after sleep · not restarted: ${replaceControls(notRestored, " ")} —`
    : "— resumed after sleep —"
  const script = `printf '\\033[2m'; cat ${shq(file)} 2>/dev/null; rm -f ${shq(file)}; printf '\\033[0m\\n\\033[2m%s\\033[0m\\n' "$1"; exec bash`
  return `bash -c ${shq(script)} teros-resume ${shq(marker)}`
}
