#!/usr/bin/env node
/**
 * Fails when a place that names the Node major disagrees with `.nvmrc`:
 * Dockerfile stages built from the official `node` image, `engines.node` in
 * the root package.json, and CI workflows that set `node-version` to a literal.
 *
 * It looks at the repository's files: the ones git tracks under the root. A
 * file the repository does not hold (an untracked directory such as a
 * workspace checked out on a server) is not the repository's and is not read.
 * The root must be a git work tree.
 *
 * Usage: node scripts/check-node-version.mjs [repository root]
 *
 * @spec NODERT-REQ-6
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '.');
const problems = [];

/** The files git tracks under the root that exist in the work tree, as absolute paths. */
function trackedFiles() {
  let out;
  try {
    out = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  } catch (err) {
    console.error(`${root} is not a git work tree: the check reads the repository's tracked files (${err.message.split('\n')[0]})`);
    process.exit(1);
  }
  return out
    .split('\0')
    .filter((rel) => rel !== '')
    .map((rel) => join(root, rel))
    .filter((file) => existsSync(file));
}
const files = trackedFiles();

const nvmrc = readFileSync(join(root, '.nvmrc'), 'utf8');
const major = nvmrc.trim();
if (!/^\d+$/.test(major)) {
  console.error(`.nvmrc:1 must hold the Node major as a bare integer, found ${JSON.stringify(nvmrc)}`);
  process.exit(1);
}

function eachLine(file, visit) {
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, i) => visit(line, i + 1));
}

// Dockerfile stages from the official image: `FROM node:<major>-<variant>`, also
// spelled `library/node` or `docker.io/library/node`. A stage that names no major
// (`node`, `node:lts-alpine`) disagrees too. Images that bring their own Node
// (Playwright, waha, Bun, nginx) do not match.
const FROM_NODE = /^\s*FROM\s+(?:--platform=\S+\s+)?(?:docker\.io\/)?(?:library\/)?node(?::([^\s@]+))?(?:@\S+)?(?:\s|$)/i;
files.forEach((file) => {
  if (!/^Dockerfile(\.|$)/.test(basename(file))) return;
  eachLine(file, (line, n) => {
    const m = FROM_NODE.exec(line);
    if (!m) return;
    const tag = m[1] ?? '';
    const found = /^(\d+)(?:[.-]|$)/.exec(tag)?.[1];
    if (found !== major) {
      const uses = found ? `node:${found}` : `node${tag ? `:${tag}` : ''} (no major)`;
      problems.push(`${relative(root, file)}:${n} uses ${uses}, .nvmrc says ${major}`);
    }
  });
});

// engines.node in the root package.json is the range of the major.
const pkgFile = join(root, 'package.json');
const expectedRange = `>=${major} <${Number(major) + 1}`;
const pkgText = readFileSync(pkgFile, 'utf8');
const engines = JSON.parse(pkgText).engines?.node;
if (engines !== expectedRange) {
  const at = pkgText.split('\n').findIndex((l) => /"engines"/.test(l)) + 1;
  problems.push(
    `package.json:${at || 1} engines.node is ${JSON.stringify(engines)}, .nvmrc says ${major} (expected "${expectedRange}")`,
  );
}

// CI takes the version from .nvmrc, never from a literal.
const workflows = join(root, '.github', 'workflows');
files
  .filter((file) => file.startsWith(`${workflows}/`) && /\.ya?ml$/.test(basename(file)))
  .forEach((file) => {
    eachLine(file, (line, n) => {
      if (/^\s*node-version\s*:/.test(line)) {
        problems.push(
          `${relative(root, file)}:${n} sets node-version to a literal; use "node-version-file: .nvmrc"`,
        );
      }
    });
  });

if (problems.length > 0) {
  for (const p of problems) console.error(p);
  console.error(`\n${problems.length} place(s) disagree with .nvmrc (Node ${major}).`);
  process.exit(1);
}
console.log(`Node ${major}: Dockerfiles, engines and CI agree with .nvmrc.`);
