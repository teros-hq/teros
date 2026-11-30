/**
 * Content body policy — ONE policy for every tool that writes page / blogpost / comment bodies.
 *
 * Confluence does NOT understand Markdown. Its v2 write API accepts representations
 * `storage` (XHTML-based "storage format"), `atlas_doc_format` (ADF JSON) and the legacy `wiki`.
 * This app does NOT convert Markdown (a lossy converter would silently mangle tables, macros and
 * code blocks of a corporate wiki). Instead `bodyFormat` is explicit:
 *
 *   storage (default)   `body` is a storage-format XHTML string, e.g. "<p>Hello <strong>team</strong></p>".
 *                       A string without any tag (plain text / Markdown) is REJECTED before the request,
 *                       with the fix spelled out — never stored as a single collapsed blob.
 *   atlas_doc_format    `body` is an ADF document: object {"type":"doc","version":1,"content":[…]} or its
 *                       JSON string. Sent as a JSON string (what the API expects).
 *   plain               convenience: `body` is plain text, HTML-escaped and converted to storage format:
 *                       blank-line separated blocks → <p>, single newline → <br/>. No Markdown is interpreted
 *                       (`**x**` stays literal).
 *
 * `wiki` (legacy wiki markup) is deliberately not offered: agents confuse it with Markdown.
 */

export type BodyFormat = 'storage' | 'atlas_doc_format' | 'plain';

export const BODY_FORMATS: BodyFormat[] = ['storage', 'atlas_doc_format', 'plain'];

export interface WriteBody {
  representation: 'storage' | 'atlas_doc_format';
  value: string;
}

export function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Plain text → storage format (`<p>` per blank-line separated block, `<br/>` per newline). */
export function plainToStorage(text: string): string {
  const blocks = text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((b) => b.replace(/^\n+|\n+$/g, ''))
    .filter((b) => b.trim() !== '');
  if (blocks.length === 0) throw new Error('body is empty: nothing to write.');
  return blocks.map((b) => `<p>${escapeXml(b).replace(/\n/g, '<br/>')}</p>`).join('');
}

function isAdfDoc(v: unknown): boolean {
  if (v === null || typeof v !== 'object') return false;
  const d = v as Record<string, unknown>;
  return d.type === 'doc' && d.version === 1 && Array.isArray(d.content);
}

/** Validate `body` + `bodyFormat` and return the v2 `{representation, value}` pair. Throws on anything ambiguous. */
export function buildBody(body: unknown, bodyFormat: unknown): WriteBody {
  const format = (bodyFormat === undefined || bodyFormat === null || bodyFormat === '' ? 'storage' : bodyFormat) as string;
  if (!BODY_FORMATS.includes(format as BodyFormat)) {
    throw new Error(
      `bodyFormat ${JSON.stringify(format)} is not supported. Use "storage" (XHTML, default), "atlas_doc_format" (ADF) or "plain" (plain text). Markdown and legacy "wiki" markup are not accepted.`,
    );
  }
  if (body === undefined || body === null || body === '') throw new Error('body is required.');

  if (format === 'plain') {
    if (typeof body !== 'string') throw new Error('body must be a string when bodyFormat is "plain".');
    return { representation: 'storage', value: plainToStorage(body) };
  }

  if (format === 'storage') {
    if (typeof body !== 'string') throw new Error('body must be a string of storage-format XHTML when bodyFormat is "storage".');
    if (!/<[a-zA-Z][^>]*>/.test(body)) {
      throw new Error(
        'body contains no markup. With bodyFormat "storage" the body must be storage-format XHTML, e.g. "<h2>Title</h2><p>Text with <strong>bold</strong>.</p>". ' +
          'Markdown is NOT converted by this app (it would be stored literally). For plain text pass bodyFormat "plain"; for rich content write storage XHTML or ADF.',
      );
    }
    return { representation: 'storage', value: body };
  }

  // atlas_doc_format
  let doc: unknown = body;
  if (typeof body === 'string') {
    try {
      doc = JSON.parse(body);
    } catch {
      throw new Error('body is not valid JSON; with bodyFormat "atlas_doc_format" pass an ADF document object or its JSON string.');
    }
  }
  if (!isAdfDoc(doc)) {
    throw new Error('body is not an ADF document: expected {"type":"doc","version":1,"content":[…]}.');
  }
  return { representation: 'atlas_doc_format', value: JSON.stringify(doc) };
}

/** JSON schema fragments reused by every tool that writes a body. */
export const BODY_PARAM = {
  description:
    'Content body. bodyFormat "storage" (default): storage-format XHTML string, e.g. "<p>Hello <strong>team</strong></p>" (Markdown is NOT converted — a string without tags is rejected). "atlas_doc_format": ADF document object {"type":"doc","version":1,"content":[...]} or its JSON string. "plain": plain text (escaped; blank line = new paragraph).',
  oneOf: [{ type: 'string' }, { type: 'object' }],
};

export const BODY_FORMAT_PARAM = {
  type: 'string',
  enum: ['storage', 'atlas_doc_format', 'plain'],
  description: 'How to interpret `body` (default "storage"). There is no Markdown option on purpose — see the body description.',
};
