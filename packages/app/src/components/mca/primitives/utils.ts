export function formatDuration(ms?: number): string {
  if (ms === undefined) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function getShortToolName(toolName: string): string {
  const parts = toolName.split('_');
  return parts[parts.length - 1] || toolName;
}

// getShortToolName/humanizeLabel can both return '' for a degenerate
// toolName (empty string, or a name that is just "_" — humanizeLabel strips
// underscores to a blank string). Callers that feed this into a "must never
// be blank" slot (e.g. PermissionDetail's fallbackText) need something
// always non-empty, so fall back to the raw toolName. Used by
// withPermissionSupport for the per-card intent.
export function humanToolLabel(toolName: string): string {
  return humanizeLabel(getShortToolName(toolName)) || toolName;
}

export function parseOutput<T>(output: string): T | string | null {
  try {
    return JSON.parse(output) as T;
  } catch {
    return output;
  }
}

export function truncate(text: string, maxLength = 50): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}...`;
}

export function isSuccessMessage(parsed: unknown): boolean {
  return (
    typeof parsed === 'string' &&
    (parsed.includes('✅') ||
      parsed.includes('success') ||
      parsed.includes('Success') ||
      parsed.includes('deleted') ||
      parsed.includes('archived') ||
      parsed.includes('added'))
  );
}

/**
 * Converts technical identifiers (camelCase, snake_case, kebab-case) to
 * human-readable Title Case labels. Useful for rendering object fields
 * where the keys are technical but the UI shows them to humans.
 *
 *   humanizeLabel('createdAt')  // → 'Created At'
 *   humanizeLabel('mca_id')     // → 'Mca Id'
 *   humanizeLabel('user-name')  // → 'User Name'
 */
export function humanizeLabel(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

/**
 * Detects values that add no information for the user (empty strings or
 * trivial serializations of null/undefined/empty structures). Useful
 * for filtering empty fields before painting them in a KeyValueGrid.
 */
export function isEmptyValue(value: string): boolean {
  const v = value.trim();
  return v === '' || v === '[]' || v === '{}' || v === 'null' || v === 'undefined';
}
