#!/usr/bin/env node

import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const INSTALL_FIELDS = [
  "name",
  "version",
  "private",
  "workspaces",
  "packageManager",
  "bin",
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "peerDependenciesMeta",
  "resolutions",
  "os",
  "cpu",
];

const BUILD_FIELDS = [
  "type",
  "main",
  "module",
  "types",
  "typings",
  "exports",
  "imports",
  "browser",
  "react-native",
  "expo",
];

const LIFECYCLE = ["preinstall", "install", "postinstall", "prepare"];

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

function normalize(manifest, isRoot, build) {
  const out = {};
  const fields = build ? [...INSTALL_FIELDS, ...BUILD_FIELDS] : INSTALL_FIELDS;
  for (const field of fields) {
    if (field === "version" && isRoot) continue;
    if (manifest[field] !== undefined) out[field] = manifest[field];
  }
  const scripts = {};
  for (const name of build ? [...LIFECYCLE, "build"] : LIFECYCLE) {
    if (manifest.scripts?.[name] !== undefined) scripts[name] = manifest.scripts[name];
  }
  if (Object.keys(scripts).length > 0) out.scripts = scripts;
  return out;
}

const [root, mode] = process.argv.slice(2);
if (!root) {
  console.error("usage: normalize-manifests.mjs <dir> [build]");
  process.exit(2);
}
const build = mode === "build";

const rootManifest = join(root, "package.json");
for await (const path of walk(root)) {
  if (path !== rootManifest && !path.endsWith("/package.json")) continue;
  const manifest = JSON.parse(await readFile(path, "utf8"));
  const normalized = normalize(manifest, path === rootManifest, build);
  await writeFile(path, `${JSON.stringify(normalized, null, 2)}\n`);
}
