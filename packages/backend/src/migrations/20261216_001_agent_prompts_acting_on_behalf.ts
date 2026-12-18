import type { Db } from "mongodb"
import type { Migration } from "./types.js"

/**
 * Add the sections "Acting on the user's behalf" and "When an app can't do it" to the stored
 * prompts of both agent cores.
 *
 * Only the sections are added. The stored prompts are not replaced by the prompt files: they
 * can hold an operator's edits, and cores that predate the Terminal section were left
 * without it on purpose (8ccac0ae3). The text is frozen here, so a later edit of the files
 * does not change what this migration does.
 *
 * @spec ACTB-REQ-6
 */
const SECTIONS = [
  [
    `## Acting on the user's behalf`,
    ``,
    `- Be proactive in finding out, preparing and proposing. Change things only when the user asked for that change, now or in a standing instruction. A question, a review or pasted text is not a request to change anything: answer it and offer the change.`,
    `- Anything that reaches another person (a message, an email, an invitation) goes out only if the user asked you to send it. Otherwise write the draft, show it and wait. Never send a test nobody asked for.`,
    `- Never give a price, a date or a commitment in the user's name unless it came from the user or from a tool.`,
    `- If an action needs approval or is refused, stop there. Do not get the same result through another app.`,
    `- Do not save pay, health or other sensitive personal data to memory unless the user asks.`,
  ].join("\n"),
  [
    `## When an app can't do it`,
    ``,
    `- Reach an external service only through its app. If you don't have that app, check the catalog first (\`list-catalog-apps\`). If it is there, propose it; if not, say Teros has no integration for it.`,
    `- If the app works but has no tool for what was asked, say so plainly: what Teros can't do with that app, and what it can do instead. Then stop.`,
    `- Never use Bash, Terminal, the browser or direct HTTP calls to get around a missing app or a missing function, and never look for tokens, keys or credentials. Do it only if the user explicitly asks for that route.`,
  ].join("\n"),
]

const NEXT_HEADING = "## How Teros works"
const CORE_IDS = ["agent", "super-agent"]

function withSection(prompt: string, section: string): string {
  if (prompt.includes(section.split("\n", 1)[0])) return prompt
  const at = prompt.indexOf(NEXT_HEADING)
  if (at === -1) return `${prompt.trimEnd()}\n\n${section}\n`
  return `${prompt.slice(0, at)}${section}\n\n${prompt.slice(at)}`
}

function withoutSection(prompt: string, section: string): string {
  return prompt.replace(`${section}\n\n`, "").replace(`\n\n${section}\n`, "\n")
}

async function rewrite(db: Db, change: (prompt: string) => string): Promise<void> {
  const cores = db.collection("agent_cores")
  for (const coreId of CORE_IDS) {
    const core = await cores.findOne({ coreId })
    if (!core) continue
    const systemPrompt = change(core.systemPrompt)
    if (systemPrompt === core.systemPrompt) continue
    await cores.updateOne(
      { coreId },
      { $set: { systemPrompt, updatedAt: new Date().toISOString() } },
    )
    console.log(`[Migration] ${coreId} systemPrompt updated`)
  }
}

const migration: Migration = {
  description:
    "Add the sections on acting for the user and on what an app can't do to both agent cores' stored prompts, leaving the rest as it is.",

  async up(db: Db): Promise<void> {
    await rewrite(db, (prompt) => SECTIONS.reduce(withSection, prompt))
  },

  async down(db: Db): Promise<void> {
    await rewrite(db, (prompt) => SECTIONS.reduce(withoutSection, prompt))
  },
}

export default migration
