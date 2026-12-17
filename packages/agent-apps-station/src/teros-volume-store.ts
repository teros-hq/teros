/**
 * The Volume of a Workspace, as the Teros Station sees it: the Workspace's
 * existing Teros volume (`workspaces.volumeId` → `volumes.hostPath`), the same
 * directory the Teros app and the containers of MCAs see.
 *
 * API mode resolves the directory from the database on every operation.
 * Mount mode hands the same directory to the Instance (agentapps spec
 * DATASTORE, "the Volume itself, never a copy").
 *
 * The operations behave like `LocalVolumeStore` of `@agentapps/station`, whose
 * Volume root is fixed to `{base}/ws_{workspaceId}/workspace` and so cannot be
 * pointed at a Teros volume.
 */

import { mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { type DirEntry, ErrorCode, FileErrorCode, type FileStat } from '@agentapps/protocol';
import { resolveVolumePath, type VolumeResult, type VolumeStore } from '@agentapps/station';
import type { Db } from 'mongodb';

function toErrorResult(err: unknown): VolumeResult<never> {
  const code = (err as NodeJS.ErrnoException)?.code;
  const message = err instanceof Error ? err.message : String(err);
  let errorCode: string | undefined;
  if (code === ErrorCode.INVALID_ARGUMENTS) errorCode = ErrorCode.INVALID_ARGUMENTS;
  else if (code === 'ENOENT') errorCode = FileErrorCode.FILE_NOT_FOUND;
  else if (code === 'EACCES') errorCode = FileErrorCode.INVALID_PATH;
  else errorCode = code;
  return { success: false, error: message, errorCode };
}

class NoVolume extends Error {
  readonly code = 'ENOENT';
}

/**
 * `VolumeStore` over the Teros volume of each Workspace.
 *
 * @spec AASTN-REQ-3
 */
export class TerosVolumeStore implements VolumeStore {
  constructor(
    private readonly db: Db,
    private readonly mountRoot: (workspaceId: string) => string | null,
  ) {}

  /** The Workspace's volume directory, read from the Teros database. */
  async rootOf(workspaceId: string): Promise<string> {
    const workspace = await this.db.collection('workspaces').findOne({ workspaceId });
    if (!workspace?.volumeId) throw new NoVolume(`Workspace has no volume: ${workspaceId}`);
    const volume = await this.db.collection('volumes').findOne({ volumeId: workspace.volumeId });
    if (!volume?.hostPath) throw new NoVolume(`Volume not found: ${workspace.volumeId}`);
    return resolve(volume.hostPath as string);
  }

  mountPath(workspaceId: string): string | null {
    return this.mountRoot(workspaceId);
  }

  async readDir(workspaceId: string, path: string): Promise<VolumeResult<DirEntry[]>> {
    try {
      const absPath = resolveVolumePath(await this.rootOf(workspaceId), path || '.');
      const entries = await readdir(absPath, { withFileTypes: true });
      const result: DirEntry[] = [];
      for (const entry of entries) {
        let s: Awaited<ReturnType<typeof stat>>;
        try {
          s = await stat(join(absPath, entry.name));
        } catch {
          continue; // broken symlink or a race
        }
        result.push({
          name: entry.name,
          type: entry.isDirectory() ? 'directory' : 'file',
          size: entry.isDirectory() ? 0 : s.size,
          modifiedAt: s.mtime.toISOString(),
        });
      }
      return { success: true, data: result };
    } catch (err) {
      return toErrorResult(err);
    }
  }

  async readFile(
    workspaceId: string,
    path: string,
  ): Promise<VolumeResult<{ data: string; size: number; modifiedAt: string }>> {
    try {
      const absPath = resolveVolumePath(await this.rootOf(workspaceId), path);
      const s = await stat(absPath);
      if (s.isDirectory()) {
        return {
          success: false,
          error: 'Path is a directory, not a file',
          errorCode: FileErrorCode.INVALID_PATH,
        };
      }
      const buf = await readFile(absPath);
      return {
        success: true,
        data: { data: buf.toString('base64'), size: buf.length, modifiedAt: s.mtime.toISOString() },
      };
    } catch (err) {
      return toErrorResult(err);
    }
  }

  async writeFile(
    workspaceId: string,
    path: string,
    dataBase64: string,
  ): Promise<VolumeResult<void>> {
    try {
      const root = await this.rootOf(workspaceId);
      const absPath = resolveVolumePath(root, path);
      await mkdir(join(absPath, '..'), { recursive: true });
      await writeFile(absPath, Buffer.from(dataBase64, 'base64'));
      return { success: true };
    } catch (err) {
      return toErrorResult(err);
    }
  }

  async delete(workspaceId: string, path: string, recursive: boolean): Promise<VolumeResult<void>> {
    try {
      const root = await this.rootOf(workspaceId);
      const absPath = resolveVolumePath(root, path);
      if (absPath === root) {
        return {
          success: false,
          error: 'Cannot delete the volume root',
          errorCode: FileErrorCode.INVALID_PATH,
        };
      }
      const s = await stat(absPath);
      if (s.isDirectory() && !recursive) {
        if ((await readdir(absPath)).length > 0) {
          return {
            success: false,
            error: 'Directory is not empty — use recursive: true to delete',
            errorCode: FileErrorCode.INVALID_PATH,
          };
        }
        await rmdir(absPath);
      } else {
        await rm(absPath, { recursive });
      }
      return { success: true };
    } catch (err) {
      return toErrorResult(err);
    }
  }

  async stat(workspaceId: string, path: string): Promise<VolumeResult<FileStat>> {
    try {
      const root = await this.rootOf(workspaceId);
      const absPath = resolveVolumePath(root, path || '.');
      const s = await stat(absPath);
      const isDir = s.isDirectory();
      const relPath = absPath === root ? '.' : absPath.slice(root.length + 1);
      return {
        success: true,
        data: {
          path: relPath.split(sep).join('/') || '.',
          type: isDir ? 'directory' : 'file',
          size: isDir ? 0 : s.size,
          createdAt: s.birthtime.toISOString(),
          modifiedAt: s.mtime.toISOString(),
        },
      };
    } catch (err) {
      return toErrorResult(err);
    }
  }

  async mkdir(workspaceId: string, path: string): Promise<VolumeResult<void>> {
    try {
      await mkdir(resolveVolumePath(await this.rootOf(workspaceId), path), { recursive: true });
      return { success: true };
    } catch (err) {
      return toErrorResult(err);
    }
  }
}
