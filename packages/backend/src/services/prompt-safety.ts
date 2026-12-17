/**
 * prompt-safety — sanitization of the collaborative content that reaches the system
 * prompt in production (TER-379 / SEC-002/003/013).
 *
 * Two independent concerns:
 *
 *  1. **Reject** invisible / dangerous bidi Unicode (fail-loud, NEVER
 *     silence — the "No Fallbacks" principle). These code points hide
 *     prompt-injection payloads from the person reviewing a skill while the LLM does
 *     read them. Runs at write-time (skill-service create/update).
 *
 *  2. **Neutralize** the structural tags with which the prompt wraps the
 *     content, so that a body/context cannot close its block
 *     (`</skill>`, `</project>`, `</context>`) nor forge a new one. Runs at
 *     render-time (model-service.buildSystemPrompt).
 *
 * The logic of (1) and the non-destructive neutralization of (2) are ported from
 * `packages/shared/src/skill-format/sanitize.ts` from the branch
 * `fix/skills-v2-security-hardening` (Skills v2, still experimental/unmerged).
 * Skills v2 will replace this render with `system-prompt-builder.ts`; meanwhile
 * the vector lives in `model-service.ts` and prod needs the defense here.
 * When v2 lands, both sides converge on the `skill-format` module.
 *
 * It is defense in depth over the skill CRUD authz (TER-481), not a
 * replacement for it — prompt injection is not fully "solved" (known limit).
 */

/**
 * Forbidden code points. Chosen to catch the real attack channels without
 * false positives on legitimate text:
 *  - U+E0000–U+E007F  Unicode tags (invisible; never legitimate in prose)
 *  - U+200B           zero-width space
 *  - U+202A–U+202E    bidi embeddings/overrides (Trojan Source)
 *  - U+2060–U+2064    word joiner + invisible math operators
 *  - U+2066–U+2069    bidi isolates (Trojan Source)
 *  - U+FEFF           BOM interior / zero-width no-break space
 *
 * Deliberately NOT included (legitimate uses): U+200C/U+200D (ZWNJ/ZWJ —
 * Indic/Persian scripts and emoji ZWJ sequences) and U+200E/U+200F
 * (LRM/RLM, directional marks of normal bidi text).
 */
const DANGEROUS_UNICODE =
  /[\u{E0000}-\u{E007F}\u{200B}\u{202A}-\u{202E}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{FEFF}]/u

const DANGEROUS_UNICODE_GLOBAL = new RegExp(DANGEROUS_UNICODE.source, "gu")

/**
 * SEC-013: hard cap on the skill content size (in UTF-16 units). Skill
 * instructions are prose; 256 KiB is already well above any
 * real skill and below a level that would threaten the context window or
 * the backend memory.
 */
export const MAX_SKILL_CONTENT_CHARS = 256 * 1024

/** Thrown by `assertSafeSkillText` so the caller can map it to a stable code. */
export class SkillSanitizationError extends Error {
  constructor(
    message: string,
    public readonly field: string,
    public readonly codepoint: string,
    public readonly index: number,
  ) {
    super(message)
    this.name = "SkillSanitizationError"
  }
}

function formatCodepoint(cp: number): string {
  return `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`
}

/**
 * Returns the first forbidden code point in `text` (with its offset), or `null`
 * if the text is clean.
 */
export function findDangerousUnicode(text: string): { codepoint: string; index: number } | null {
  DANGEROUS_UNICODE_GLOBAL.lastIndex = 0
  const m = DANGEROUS_UNICODE_GLOBAL.exec(text)
  if (!m) return null
  const cp = m[0].codePointAt(0)
  return { codepoint: formatCodepoint(cp ?? 0), index: m.index }
}

/**
 * Throws `SkillSanitizationError` if `text` carries an invisible/bidi code point
 * that could slip hidden instructions into the model. `field` names the offending
 * field for the error message.
 */
export function assertSafeSkillText(text: string, field: string): void {
  const hit = findDangerousUnicode(text)
  if (hit) {
    throw new SkillSanitizationError(
      `${field} contains a disallowed invisible/bidi Unicode character (${hit.codepoint} at offset ${hit.index}). ` +
        "Such characters can hide instructions from human review and are not permitted.",
      field,
      hit.codepoint,
      hit.index,
    )
  }
}

/**
 * Neutralizes the structural tags the system prompt uses as a wrapper
 * (`<skill>`, `<project>`, `<context>`, `<available_skills>`, `<file>`, `<decisions_in_force>`,
 * `<app_instructions>`, `<app_rules>`, `<app_context>`, `<environment>`), so
 * that the content CANNOT emit a literal `</skill>` (etc.) and escape its
 * block or forge a new one. Only the `<` of one of our known tag
 * names is escaped to `&lt;`; any other `<` (markdown / normal code) stays
 * intact → non-destructive for legitimate content. The model decodes
 * `&lt;` as `<`, so the text reads the same; it only loses the ability to
 * break the structure.
 */
const PROMPT_BLOCK_TAG = /<(\/?)(available_skills|skill|loaded_skill|project|context|file|decisions_in_force|app_instructions|app_rules|app_context|environment)\b/gi

/** @spec AINS-REQ-3, MINS-REQ-4 */
export function neutralizePromptTags(text: string): string {
  return text.replace(PROMPT_BLOCK_TAG, "&lt;$1$2")
}

/** Escapes a value interpolated into an XML attribute (`name="…"`). */
export function escapePromptBlockAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}
