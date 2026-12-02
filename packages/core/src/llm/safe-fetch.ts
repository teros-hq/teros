/**
 * SSRF-safe download fetch (TER-508 / TER-458).
 *
 * `fetch` with the default `redirect: 'follow'` lets a host in the allowlist
 * with an open redirect bounce the download to an internal IP or to the cloud
 * metadata endpoint (169.254.169.254) → IAM credential theft. Validating
 * only the entry URL is NOT enough: the redirect hops have to be revalidated.
 *
 * This helper follows redirects MANUALLY and revalidates EVERY hop against
 * `isValidUrl`, with a hop cap. It is extracted on purpose: the same
 * pattern lived duplicated and inline in `ImagePipeline.downloadImage`, and it was exactly
 * that duplication that left `DocumentExtractor.downloadDocument` unprotected
 * (the twin of TER-508). A single helper means no download path with an
 * allowlist can ever forget the revalidation again.
 */

/** Cap of redirects to follow in one download (every hop is revalidated). */
export const MAX_DOWNLOAD_REDIRECTS = 5;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])

export function ownServerFetchUrl(url: string): string {
  const port = process.env.PORT
  if (!port) return url
  try {
    const target = new URL(url)
    for (const base of [process.env.STATIC_BASE_URL, process.env.SERVER_BASE_URL]) {
      if (!base) continue
      const own = new URL(base)
      if (own.origin !== target.origin || !LOOPBACK_HOSTS.has(own.hostname)) continue
      if (own.port === port) return url
      return `http://127.0.0.1:${port}${target.pathname}${target.search}`
    }
  } catch {
    return url
  }
  return url
}

/** Thrown when a hop points to a destination that is not allowed or the redirect is invalid. */
export class SsrfRedirectError extends Error {
  constructor(
    message: string,
    public readonly requestedUrl: string,
  ) {
    super(message)
    this.name = "SsrfRedirectError"
  }
}

/**
 * Like `fetch`, but following redirects by hand and revalidating every hop.
 * Throws `SsrfRedirectError` if a `Location` does not pass `isValidUrl`, if the
 * header is missing, if it is malformed, or if `maxRedirects` is exceeded. Returns the
 * first NON-redirect response (the caller checks `response.ok`).
 */
export async function fetchFollowingRedirectsSafely(
  url: string,
  opts: {
    isValidUrl: (candidate: string) => boolean
    signal?: AbortSignal
    maxRedirects?: number
  },
): Promise<Response> {
  const maxRedirects = opts.maxRedirects ?? MAX_DOWNLOAD_REDIRECTS
  let currentUrl = url
  let hop = 0

  while (true) {
    const response = await fetch(ownServerFetchUrl(currentUrl), {
      redirect: "manual",
      signal: opts.signal,
    })

    // Not a 3xx redirect → return it as is (the caller validates response.ok).
    if (response.status < 300 || response.status >= 400) {
      return response
    }

    if (hop >= maxRedirects) {
      throw new SsrfRedirectError(`Too many redirects (>${maxRedirects})`, url)
    }

    const location = response.headers.get("location")
    if (!location) {
      throw new SsrfRedirectError(`Redirect (${response.status}) with no Location header`, url)
    }

    let nextUrl: string
    try {
      // Resolve relative against the current URL (servers may return a relative Location).
      nextUrl = new URL(location, currentUrl).toString()
    } catch {
      throw new SsrfRedirectError(`Malformed redirect Location: ${location}`, url)
    }

    if (!opts.isValidUrl(nextUrl)) {
      throw new SsrfRedirectError(`Blocked SSRF redirect to non-allowed target: ${nextUrl}`, url)
    }

    currentUrl = nextUrl
    hop++
  }
}
