/**
 * Backend origin an MCA calls for uploads, callbacks, and similar.
 *
 * Spawn sets `MCA_BACKEND_URL`. A missing value is an error. The SDK does not
 * substitute `https://be.teros.ai` or any other host.
 */

/**
 * @spec BURL-REQ-1
 */
export function requireBackendUrl(): string {
  const raw = process.env.MCA_BACKEND_URL?.trim() ?? '';
  if (!raw) {
    throw new Error(
      'MCA_BACKEND_URL is required. This MCA does not default to a Teros host. Spawn must set MCA_BACKEND_URL before the process starts.',
    );
  }
  return raw;
}

/**
 * OAuth callback from the `REDIRECT_URIS` secret.
 * A JSON array uses the first entry. A plain URL is used as written.
 * A missing value throws. There is no production callback default.
 *
 * @spec BURL-REQ-3
 */
export function requireRedirectUri(raw: string | undefined | null): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) {
    throw new Error(
      'REDIRECT_URIS is required. This MCA does not default the OAuth callback to a Teros host.',
    );
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) {
      const first = parsed[0];
      if (typeof first !== 'string' || !first.trim()) {
        throw new Error(
          'REDIRECT_URIS is required. This MCA does not default the OAuth callback to a Teros host.',
        );
      }
      return first.trim();
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return text;
}
