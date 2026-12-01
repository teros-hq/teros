#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '.');
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const dep = (rel, name) => {
  const pkg = JSON.parse(read(rel));
  return pkg.dependencies?.[name] ?? pkg.devDependencies?.[name];
};

const dockerfile = 'packages/e2e/Dockerfile.browser';
const image = /^FROM\s+mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-/m.exec(read(dockerfile))?.[1];
if (!image) {
  console.error(`${dockerfile} does not start FROM mcr.microsoft.com/playwright:v<version>-<distro>`);
  process.exit(1);
}

const pins = [['scripts/playwright-smoke/runner/package.json', '@playwright/test']];
const problems = pins
  .map(([file, name]) => [file, name, dep(file, name)])
  .filter(([, , version]) => version !== image)
  .map(([file, name, version]) => `${file} pins ${name} ${JSON.stringify(version)}, ${dockerfile} runs the browsers of Playwright ${image}`);

if (problems.length > 0) {
  console.error(problems.join('\n'));
  console.error('Bump the runner and the image together: the e2e container runs the browsers the image ships.');
  process.exit(1);
}
console.log(`The e2e runner and its image are both on Playwright ${image}`);
