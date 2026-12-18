/**
 * Project Tree Generator
 *
 * Generates a hierarchical tree view of files in a directory
 * Similar to Alice's Ripgrep.tree() but using Bun's native utilities
 */

import { readdir } from 'fs/promises';
import { join } from 'path';

interface TreeNode {
  name: string;
  isDirectory: boolean;
  children: TreeNode[];
}

export interface TreeOptions {
  cwd: string;
  limit?: number;
  excludePatterns?: string[];
}

const DEFAULT_EXCLUDE = [
  '.git',
  'node_modules',
  '.bun',
  'dist',
  'build',
  '.opencode',
  '.next',
  '.turbo',
  'coverage',
  '.vscode',
  '.idea',
];

/**
 * Reads the folders level by level and stops at `limit` entries: it runs in
 * every turn of every agent, and a workspace can have hundreds of thousands of files.
 */
export async function generateProjectTree(options: TreeOptions): Promise<string> {
  const { cwd, limit = 200, excludePatterns = DEFAULT_EXCLUDE } = options;
  const read = (path: string) => readFolder(path, excludePatterns);

  const root: TreeNode = { name: '', isDirectory: true, children: [] };
  let folders = [{ node: root, path: cwd }];
  let left = limit;

  while (folders.length > 0) {
    const found = await Promise.all(folders.map(({ path }) => read(path)));

    // Every folder of the level gets its first entry, then its second, and so on.
    const widest = Math.max(...found.map((entries) => entries.length));
    for (let i = 0; i < widest && left > 0; i++) {
      for (let f = 0; f < folders.length && left > 0; f++) {
        const entry = found[f][i];
        if (!entry) continue;
        folders[f].node.children.push(entry);
        left--;
      }
    }

    const shown = folders.flatMap(({ node, path }) =>
      node.children
        .filter((child) => child.isDirectory)
        .map((child) => ({ node: child, path: join(path, child.name) })),
    );
    folders.forEach(({ node }, f) => {
      const hidden = found[f].length - node.children.length;
      if (hidden > 0) {
        node.children.push({ name: `[${hidden} truncated]`, isDirectory: false, children: [] });
      }
    });
    folders = shown;
  }

  return renderTree(root);
}

/** The folders and files in a folder, folders first. Empty when it cannot be read. */
async function readFolder(path: string, excludePatterns: string[]): Promise<TreeNode[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((e) => (e.isDirectory() || e.isFile()) && !excludePatterns.includes(e.name))
    .map((e) => ({ name: e.name, isDirectory: e.isDirectory(), children: [] }))
    .sort((a, b) =>
      a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name) : a.isDirectory ? -1 : 1,
    );
}

function renderTree(root: TreeNode): string {
  const lines: string[] = [];

  function render(node: TreeNode, depth: number) {
    lines.push('\t'.repeat(depth) + node.name + (node.isDirectory ? '/' : ''));
    for (const child of node.children) {
      render(child, depth + 1);
    }
  }

  for (const child of root.children) {
    render(child, 0);
  }
  return lines.join('\n');
}
