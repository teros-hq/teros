/**
 * Atlassian Document Format (ADF) body policy — ONE policy for every tool.
 *
 * Jira Cloud REST v3 only accepts ADF for rich-text fields (issue description,
 * environment, comment bodies, worklog comments). Every tool that writes such a
 * field accepts EITHER:
 *   - a plain string  → converted to a minimal ADF document: blank-line separated
 *     blocks become paragraphs, single newlines become hard breaks. No Markdown
 *     is interpreted (`**x**` stays literal text).
 *   - an ADF document object ({type:"doc", version:1, content:[...]}) → sent verbatim,
 *     for mentions, code blocks, lists, panels, links…
 * Anything else is rejected before any request is sent.
 *
 * Reads return ADF exactly as Jira sends it (no lossy conversion).
 */

export interface AdfDoc {
  type: 'doc';
  version: 1;
  content: unknown[];
}

export function isAdfDoc(v: unknown): v is AdfDoc {
  if (v === null || typeof v !== 'object') return false;
  const d = v as Record<string, unknown>;
  return d.type === 'doc' && d.version === 1 && Array.isArray(d.content);
}

/** Plain text → minimal ADF document. Empty text is rejected (Jira rejects empty paragraphs' text nodes). */
export function textToAdf(text: string): AdfDoc {
  const blocks = text.replace(/\r\n/g, '\n').split(/\n{2,}/).filter((b) => b.trim().length > 0);
  if (blocks.length === 0) throw new Error('Text body must not be empty.');
  return {
    type: 'doc',
    version: 1,
    content: blocks.map((block) => {
      const content: unknown[] = [];
      block.split('\n').forEach((line, i) => {
        if (i > 0) content.push({ type: 'hardBreak' });
        if (line.length > 0) content.push({ type: 'text', text: line });
      });
      return { type: 'paragraph', content };
    }),
  };
}

/** Apply the body policy to one value. */
export function toAdf(name: string, value: unknown): AdfDoc {
  if (typeof value === 'string') return textToAdf(value);
  if (isAdfDoc(value)) return value;
  throw new Error(
    `${name} must be a plain string or an ADF document object ({"type":"doc","version":1,"content":[...]}) (got ${
      value === null ? 'null' : typeof value
    }).`,
  );
}

/** Rich-text system fields of an issue that must be ADF in v3. */
const ADF_ISSUE_FIELDS = ['description', 'environment'] as const;

/**
 * `fields` object of create/edit issue: converts string `description` and
 * `environment` to ADF (null is kept — it clears the field). All other keys,
 * including customfield_*, are passed through untouched: look their schema up
 * with get-edit-meta / get-create-meta-fields (a multi-line custom text field
 * also needs an ADF object; pass it explicitly).
 */
export function normalizeIssueFields(fields: Record<string, unknown>): Record<string, unknown> {
  const out = { ...fields };
  for (const key of ADF_ISSUE_FIELDS) {
    const v = out[key];
    if (v !== undefined && v !== null) out[key] = toAdf(`fields.${key}`, v);
  }
  return out;
}

/**
 * `update` object of create/edit issue: converts string bodies in
 * `comment` add/edit operations and string description/environment set operations.
 */
export function normalizeIssueUpdate(update: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, ops] of Object.entries(update)) {
    if (!Array.isArray(ops)) {
      throw new Error(`update.${field} must be an array of operations (e.g. [{"add": ...}]).`);
    }
    out[field] = ops.map((op, i) => {
      if (op === null || typeof op !== 'object') throw new Error(`update.${field}[${i}] must be an object.`);
      const o = { ...(op as Record<string, unknown>) };
      if (field === 'comment') {
        for (const verb of ['add', 'edit'] as const) {
          const payload = o[verb];
          if (payload && typeof payload === 'object' && (payload as Record<string, unknown>).body !== undefined) {
            o[verb] = { ...payload, body: toAdf(`update.comment[${i}].${verb}.body`, (payload as Record<string, unknown>).body) };
          }
        }
      } else if ((ADF_ISSUE_FIELDS as readonly string[]).includes(field)) {
        if (o.set !== undefined && o.set !== null) o.set = toAdf(`update.${field}[${i}].set`, o.set);
      }
      return o;
    });
  }
  return out;
}
