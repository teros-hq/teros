/**
 * Path safety regression tests.
 *
 * Workspace role (default): normalizeVolumePath enforces the STRICT
 * /workspace prefix — the canonical path form shared with mca.teros.bash.
 * It strips the prefix and returns the volume-relative path; relative paths
 * resolve against /workspace; any other absolute path (old bare `/` style,
 * `/workspacefoo`, traversal out)
 * throws a Forbidden-style error so agents self-correct on the next call.
 *
 * MCA_FS_ROLE is ignored: the jail does not open the host root (TCR-REQ-17).
 */

import { describe, expect, it } from 'bun:test';
import { resolveLocalRoot } from '../../src/lib/local-root';
import {
  FORBIDDEN_OUTSIDE_WORKSPACE,
  PathGuard,
  defaultRootPath,
  normalizeVolumePath,
  toUserPath,
} from '../../src/lib/path-safety';

describe('PathGuard — workspace role (strict /workspace prefix)', () => {
  it('strips the /workspace prefix to the volume-relative path', () => {
    const guard = new PathGuard();
    expect(guard.resolve('/workspace/src/file.ts')).toBe('/src/file.ts');
    expect(guard.resolve('/workspace/a.txt')).toBe('/a.txt');
  });

  it('bare /workspace resolves to the volume root', () => {
    const guard = new PathGuard();
    expect(guard.resolve('/workspace')).toBe('/');
  });

  it('rejects the old bare / style with the Forbidden hint', () => {
    const guard = new PathGuard();
    expect(() => guard.resolve('/src/file.ts')).toThrow(FORBIDDEN_OUTSIDE_WORKSPACE);
    expect(() => guard.resolve('/docs/foo.md')).toThrow(FORBIDDEN_OUTSIDE_WORKSPACE);
  });

  it('[TCR-AC-12] resolves relative paths against /workspace and still rejects escapes', () => {
    const guard = new PathGuard();
    expect(guard.resolve('notas/reunion.md')).toBe(guard.resolve('/workspace/notas/reunion.md'));
    expect(guard.resolve('./notas')).toBe(guard.resolve('/workspace/notas'));
    expect(guard.resolve('notas/reunion.md')).toBe('/notas/reunion.md');
    expect(() => guard.resolve('../etc/passwd')).toThrow(FORBIDDEN_OUTSIDE_WORKSPACE);
    expect(() => guard.resolve('/etc/passwd')).toThrow(FORBIDDEN_OUTSIDE_WORKSPACE);
    expect(() => guard.resolve('/workspace/../x')).toThrow(FORBIDDEN_OUTSIDE_WORKSPACE);
  });

  it('rejects /workspacefoo — exact segment match, not substring', () => {
    const guard = new PathGuard();
    expect(() => guard.resolve('/workspacefoo')).toThrow(FORBIDDEN_OUTSIDE_WORKSPACE);
    expect(() => guard.resolve('/workspace-x/a.txt')).toThrow(FORBIDDEN_OUTSIDE_WORKSPACE);
  });

  it('rejects /workspace/../escape (normalizes outside /workspace)', () => {
    const guard = new PathGuard();
    expect(() => guard.resolve('/workspace/../foo.md')).toThrow(FORBIDDEN_OUTSIDE_WORKSPACE);
    expect(() => guard.resolve('/workspace/a/../../b.md')).toThrow(FORBIDDEN_OUTSIDE_WORKSPACE);
  });

  it('rejects traversal that would escape the volume root', () => {
    const guard = new PathGuard();
    expect(() => guard.resolve('/workspace/foo/../../../etc/passwd')).toThrow(
      FORBIDDEN_OUTSIDE_WORKSPACE,
    );
  });

  it('normalizes . and .. within the volume', () => {
    const guard = new PathGuard();
    expect(guard.resolve('/workspace/foo/./bar')).toBe('/foo/bar');
    expect(guard.resolve('/workspace/foo/bar/../baz')).toBe('/foo/baz');
  });
});

describe('PathGuard — Windows device names', () => {
  it('rejects CON/PRN/AUX/NUL even as relative segments', () => {
    const guard = new PathGuard();
    expect(() => guard.resolve('/workspace/CON')).toThrow(/reserved device name/);
    expect(() => guard.resolve('/workspace/sub/NUL.txt')).toThrow(/reserved device name/);
  });
});

describe('PathGuard — input validation', () => {
  it('rejects empty or non-string paths', () => {
    const guard = new PathGuard();
    expect(() => guard.resolve('')).toThrow();
    // @ts-expect-error testing runtime guard
    expect(() => guard.resolve(null)).toThrow();
  });
});

describe('PathGuard — roots property', () => {
  it('returns /workspace as the only root (user-facing)', () => {
    const guard = new PathGuard();
    expect(guard.roots).toEqual(['/workspace']);
  });
});

describe('toUserPath — output convention', () => {
  it('prefixes volume paths with /workspace so outputs round-trip with bash', () => {
    expect(toUserPath('/docs/foo.md')).toBe('/workspace/docs/foo.md');
    expect(toUserPath('/')).toBe('/workspace');
  });
});

describe('defaultRootPath', () => {
  it('is /workspace in the workspace role', () => {
    expect(defaultRootPath()).toBe('/workspace');
  });
});

describe('normalizeVolumePath — standalone function', () => {
  it('rejects the bare / style with the Forbidden hint', () => {
    expect(() => normalizeVolumePath('/../../../etc')).toThrow(FORBIDDEN_OUTSIDE_WORKSPACE);
  });
  it('normalizes correctly with the prefix', () => {
    expect(normalizeVolumePath('/workspace/a/./b/../c.txt')).toBe('/a/c.txt');
  });
});

describe('PathGuard — MCA_FS_ROLE does not open the host root', () => {
  it('[TCR-AC-19] admin role is ignored: host paths stay forbidden and /workspace still maps to the volume', () => {
    const previous = {
      role: process.env.MCA_FS_ROLE,
      mount: process.env.MCA_VOLUME_MOUNT_PATH,
      workspace: process.env.MCA_WORKSPACE_PATH,
    };
    process.env.MCA_FS_ROLE = 'admin';
    delete process.env.MCA_VOLUME_MOUNT_PATH;
    delete process.env.MCA_WORKSPACE_PATH;
    try {
      const guard = new PathGuard();
      expect(() => guard.resolve('/etc/hostname')).toThrow(FORBIDDEN_OUTSIDE_WORKSPACE);
      expect(() => guard.resolve('/opt/teros/mcas/mca.teros.filesystem/manifest.json')).toThrow(
        FORBIDDEN_OUTSIDE_WORKSPACE,
      );
      expect(guard.resolve('/workspace/docs/foo.md')).toBe('/docs/foo.md');
      expect(toUserPath('/docs/foo.md')).toBe('/workspace/docs/foo.md');
      expect(toUserPath('/opt/teros')).toBe('/workspace/opt/teros');
      expect(defaultRootPath()).toBe('/workspace');
      expect(guard.roots).toEqual(['/workspace']);
      expect(() => resolveLocalRoot()).toThrow(/MCA_WORKSPACE_PATH/);
      process.env.MCA_WORKSPACE_PATH = '/srv/volumes/vol_work_1';
      expect(resolveLocalRoot()).toBe('/srv/volumes/vol_work_1');
    } finally {
      restoreEnv('MCA_FS_ROLE', previous.role);
      restoreEnv('MCA_VOLUME_MOUNT_PATH', previous.mount);
      restoreEnv('MCA_WORKSPACE_PATH', previous.workspace);
    }
  });
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
