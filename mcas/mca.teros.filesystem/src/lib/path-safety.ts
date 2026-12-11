/**
 * PathGuard — path validation for the filesystem MCA.
 *
 * The user-facing path space is `/workspace/<path>` — the same convention as
 * mca.teros.bash (container, volume mounted at /workspace) and messaging tool
 * params. `normalizeVolumePath` requires an initial `workspace` path segment
 * (exact segment match — `/workspacefoo` does NOT pass), strips it, and
 * returns the volume-relative path (`/workspace/docs/foo.md` → `/docs/foo.md`).
 * A relative path (no leading `/`) resolves against `/workspace`, like a
 * shell whose working directory is `/workspace` (mca.teros.bash starts
 * there). Any other absolute path — the old bare `/` style,
 * `/workspace/../escape` — throws a Forbidden-style error so agents
 * self-correct on the next call. Outputs keep the one canonical form.
 *
 * There is no host-root role. `MCA_FS_ROLE` is ignored. Host access is
 * Teros Remote, which replaced mca.teros.admin.filesystem on 2026-10-19.
 * @spec TCR-REQ-17
 */

const WINDOWS_DEVICE_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

function hasWindowsDeviceSegment(path: string): boolean {
  const segments = path.split(/[\\/]/);
  for (const segment of segments) {
    const base = segment.split('.')[0]?.toUpperCase();
    if (base && WINDOWS_DEVICE_NAMES.has(base)) return true;
  }
  return false;
}

/** Forbidden-style error for paths outside the canonical /workspace form. */
export const FORBIDDEN_OUTSIDE_WORKSPACE =
  'Forbidden: allowing files outside /workspace is not allowed — use /workspace/<path>';

/**
 * Normalize a user-provided path.
 *
 * A relative path resolves against `/workspace`; an absolute path must carry
 * the `/workspace` prefix (exact first segment). The prefix is stripped and
 * the volume-relative path returned. Bare `/workspace` → volume root `/`.
 * Paths that resolve outside `/workspace` are rejected.
 *
 * @spec TCR-REQ-11
 * @spec TCR-REQ-17
 */
export function normalizeVolumePath(requestedPath: string): string {
  if (!requestedPath || typeof requestedPath !== 'string') {
    throw new Error('Path must be a non-empty string');
  }

  // A relative path is relative to /workspace, the same working directory
  // bash uses. Rejecting it cost the agent a wasted call to learn a prefix it
  // could not have known. The `..` checks below still apply, so
  // `../etc/passwd` is rejected as an escape above the volume root.
  const absolute = requestedPath.startsWith('/') ? requestedPath : `/workspace/${requestedPath}`;

  if (hasWindowsDeviceSegment(absolute)) {
    throw new Error(`Invalid path: reserved device name segment (${requestedPath})`);
  }

  // Strict /workspace prefix: the first path segment must be exactly
  // `workspace` (segment match, NOT substring — `/workspacefoo` fails).
  const segments = absolute.split('/');
  if (segments[1] !== 'workspace') {
    throw new Error(FORBIDDEN_OUTSIDE_WORKSPACE);
  }

  // Normalize the remainder: resolve `.` and `..` segments. A `..` that pops
  // above the volume root (e.g. `/workspace/../foo.md`) normalizes outside
  // /workspace → Forbidden, same as a missing prefix.
  const resolved: string[] = [];
  for (let i = 2; i < segments.length; i++) {
    const part = segments[i];
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (resolved.length === 0) {
        throw new Error(FORBIDDEN_OUTSIDE_WORKSPACE);
      }
      resolved.pop();
      continue;
    }
    resolved.push(part);
  }

  return '/' + resolved.join('/');
}

/**
 * Convert a resolved internal path to the user-facing form.
 *
 * Prefix `/workspace` so outputs round-trip with bash
 * (`/docs/foo.md` → `/workspace/docs/foo.md`; volume root `/` → `/workspace`).
 *
 * @spec TCR-REQ-17
 */
export function toUserPath(internalPath: string): string {
  if (!internalPath || internalPath === '/') return '/workspace';
  return internalPath.startsWith('/')
    ? `/workspace${internalPath}`
    : `/workspace/${internalPath}`;
}

/**
 * Default root path for path-taking tools (list-files, tree-view, find-files,
 * search-in-files). Always `/workspace` (the volume root).
 *
 * @spec TCR-REQ-17
 */
export function defaultRootPath(): string {
  return '/workspace';
}

/**
 * PathGuard — path validation for the workspace volume.
 *
 * `resolve()` / `resolveNoFollow()` return the volume-relative path.
 */
export class PathGuard {
  /** User-facing root. */
  get roots(): readonly string[] {
    return ['/workspace'];
  }

  /**
   * Resolve a user-provided path to the path the storage layer expects:
   * strict /workspace prefix → volume-relative path.
   */
  resolve(requestedPath: string, _options: { forWrite?: boolean } = {}): string {
    return normalizeVolumePath(requestedPath);
  }

  /**
   * Same as resolve() — kept for API compatibility.
   */
  resolveNoFollow(requestedPath: string): string {
    return normalizeVolumePath(requestedPath);
  }
}

let defaultGuard: PathGuard | null = null;

export function getDefaultGuard(): PathGuard {
  if (!defaultGuard) {
    defaultGuard = new PathGuard();
  }
  return defaultGuard;
}

export function resetDefaultGuard(): void {
  defaultGuard = null;
}
