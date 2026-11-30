/** Argument helpers shared by every tool: strict validation, no silent coercion. */

export type Args = Record<string, unknown>;

export function strArg(args: Args, name: string, required: true): string;
export function strArg(args: Args, name: string, required?: false): string | undefined;
export function strArg(args: Args, name: string, required = false): string | undefined {
  const v = args?.[name];
  if (v === undefined || v === null || v === '') {
    if (required) throw new Error(`${name} is required.`);
    return undefined;
  }
  if (typeof v !== 'string') throw new Error(`${name} must be a string.`);
  return v;
}

/** Integer argument. Accepts integers or integer strings; anything else throws. */
export function intArg(args: Args, name: string, required: true): number;
export function intArg(args: Args, name: string, required?: false): number | undefined;
export function intArg(args: Args, name: string, required = false): number | undefined {
  const v = args?.[name];
  if (v === undefined || v === null || v === '') {
    if (required) throw new Error(`${name} is required.`);
    return undefined;
  }
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isInteger(n)) {
    throw new Error(`${name} must be an integer (got ${JSON.stringify(v)}).`);
  }
  return n;
}

export function boolArg(args: Args, name: string): boolean | undefined {
  const v = args?.[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') throw new Error(`${name} must be a boolean.`);
  return v;
}

export function objArg(args: Args, name: string, required: true): Record<string, unknown>;
export function objArg(args: Args, name: string, required?: false): Record<string, unknown> | undefined;
export function objArg(args: Args, name: string, required = false): Record<string, unknown> | undefined {
  const v = args?.[name];
  if (v === undefined || v === null) {
    if (required) throw new Error(`${name} is required.`);
    return undefined;
  }
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error(`${name} must be an object.`);
  return v as Record<string, unknown>;
}

/** Array of strings (numbers are stringified). */
export function strListArg(args: Args, name: string, required: true): string[];
export function strListArg(args: Args, name: string, required?: false): string[] | undefined;
export function strListArg(args: Args, name: string, required = false): string[] | undefined {
  const v = args?.[name];
  if (v === undefined || v === null) {
    if (required) throw new Error(`${name} is required.`);
    return undefined;
  }
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' && typeof x !== 'number')) {
    throw new Error(`${name} must be an array of strings.`);
  }
  if (required && v.length === 0) throw new Error(`${name} must not be empty.`);
  return v.map(String);
}

export function intListArg(args: Args, name: string, required: true): number[];
export function intListArg(args: Args, name: string, required?: false): number[] | undefined;
export function intListArg(args: Args, name: string, required = false): number[] | undefined {
  const v = args?.[name];
  if (v === undefined || v === null) {
    if (required) throw new Error(`${name} is required.`);
    return undefined;
  }
  if (!Array.isArray(v) || v.some((x) => !Number.isInteger(typeof x === 'string' ? Number(x) : x))) {
    throw new Error(`${name} must be an array of integers.`);
  }
  if (required && v.length === 0) throw new Error(`${name} must not be empty.`);
  return v.map(Number);
}

/** Comma-join a string list for Jira params documented as comma-separated (fields, expand). */
export function csv(list: string[] | undefined): string | undefined {
  return list && list.length > 0 ? list.join(',') : undefined;
}

/** Path segment: issue keys, ids… URL-encoded, never empty. */
export function pathArg(args: Args, name: string): string {
  return encodeURIComponent(strOrNumArg(args, name));
}

function strOrNumArg(args: Args, name: string): string {
  const v = args?.[name];
  if (v === undefined || v === null || v === '') throw new Error(`${name} is required.`);
  if (typeof v !== 'string' && typeof v !== 'number') throw new Error(`${name} must be a string or number.`);
  return String(v);
}

/** Numeric Confluence id (page, blogpost, space, comment) as a URL path segment. Digits only — never a title or key. */
export function idArg(args: Args, name: string): string {
  const v = args?.[name];
  if (v === undefined || v === null || v === '') throw new Error(`${name} is required.`);
  if (typeof v !== 'string' && typeof v !== 'number') throw new Error(`${name} must be a numeric id.`);
  const s = String(v).trim();
  if (!/^\d+$/.test(s)) {
    throw new Error(`${name} must be a numeric id (got ${JSON.stringify(v)}). Confluence v2 addresses content by numeric id, not by title or key — use search / list tools to find it.`);
  }
  return s;
}

/** Optional numeric id. */
export function optIdArg(args: Args, name: string): string | undefined {
  const v = args?.[name];
  if (v === undefined || v === null || v === '') return undefined;
  return idArg(args, name);
}
