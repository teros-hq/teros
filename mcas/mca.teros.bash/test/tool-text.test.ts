import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const tools = JSON.parse(readFileSync(join(import.meta.dir, '..', 'tools.json'), 'utf8')).tools as Array<{ name: string; description: string }>;
const bash = tools.find((t) => t.name === 'bash')!.description;

describe("the Bash tool's text", () => {
  it('[TOM-AC-17] a program that asks the person for a secret runs in a terminal, and the secret is never dropped', () => {
    expect(bash).toMatch(/password or passphrase/);
    expect(bash).toMatch(/type it there/);
    expect(bash).toMatch(/never skip/i);
  });

  it('[ACTB-AC-5] it is not a way around a Teros app', () => {
    expect(bash).toContain('not a way around a Teros app');
    expect(bash).toContain('never look for its tokens, keys or credentials');
  });

  it('[TOM-AC-22] it carries the no-destruction rule', () => {
    expect(bash).toContain('Never delete, overwrite or stop what you did not create');
  });

  it('[TOM-AC-28] commands run as root, so no sudo, and a script that calls sudo is run again without it', () => {
    expect(bash).toContain('do not use sudo');
    expect(bash).toContain('sudo: command not found');
  });

  it('[TOM-AC-30] Bash for quick commands, a terminal for the rest; files, home and packages are shared', () => {
    expect(bash).toContain('quick commands');
    expect(bash).toContain('interactive or long programs, steps the person does, and things the person watches');
    expect(bash).toContain('system packages installed in one show up in the other on first use');
    expect(bash).not.toMatch(/same Debian machine as the terminal|workspace's machine/);
  });

  it('[TOM-AC-28] when the user names a program to do the work, that program does it', () => {
    expect(bash).toMatch(/names a program/);
    expect(bash).toMatch(/npm search/);
  });
});
