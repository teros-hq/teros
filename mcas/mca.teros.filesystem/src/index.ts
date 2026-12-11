#!/usr/bin/env npx tsx

/**
 * Teros Filesystem
 *
 *   - Path validation: strict /workspace prefix, volume-relative paths via ctx.volume
 *   - Path-traversal safe
 *   - Shell-injection safe (execa with args arrays, never shell:true)
 *   - ripgrep-backed grep with content + context + pagination
 *   - structuredContent + cursor pagination + stability annotations
 */

import { McaServer } from '@teros/mca-sdk';
import {
  appendFile,
  copyFile,
  createDirectory,
  createFile,
  deleteFile,
  editFile,
  fileInfo,
  findFiles,
  hashFile,
  healthCheck,
  listFiles,
  listRoots,
  moveFile,
  patchFile,
  readBinary,
  readFile,
  readFiles,
  searchInFiles,
  treeView,
} from './tools';
import type { ToolConfig } from '@teros/mca-sdk';

export function createFilesystemServer(options: { id: string; name: string }) {
  const server = new McaServer({
    id: options.id,
    name: options.name,
    version: '2.3.0',
  });

  const register = (name: string, config: ToolConfig) => {
    server.tool(name, config);
  };

  register('-health-check', healthCheck);
  register('list-roots', listRoots);

  register('read-file', readFile);
  register('read-files', readFiles);
  register('read-binary', readBinary);
  register('create-file', createFile);
  register('append-file', appendFile);
  register('edit-file', editFile);
  register('patch-file', patchFile);

  register('list-files', listFiles);
  register('tree-view', treeView);
  register('file-info', fileInfo);
  register('hash-file', hashFile);

  register('find-files', findFiles);
  register('search-in-files', searchInFiles);

  register('delete-file', deleteFile);
  register('copy-file', copyFile);
  register('move-file', moveFile);
  register('create-directory', createDirectory);

  return server;
}

const isDirectEntry = import.meta.url === `file://${process.argv[1]}`;

if (isDirectEntry) {
  const server = createFilesystemServer({
    id: 'mca.teros.filesystem',
    name: 'Filesystem',
  });
  server
    .start()
    .then(() => {
      console.error('📁 Teros Filesystem MCA running');
    })
    .catch((error) => {
      console.error('Failed to start Teros Filesystem:', error);
      process.exit(1);
    });
}
