#!/usr/bin/env npx tsx

/**
 * mca.teros.bash - Bash command execution MCA with Streaming support
 */

import { McaServer, requireWorkspacePath, spawnWithAbort } from '@teros/mca-sdk';
import { endedLinkNote } from './step-note';

/** Workspace directory for a bash call. Not evaluated at import, so tool generation can load this file. */
function bashCwd(requested: unknown): string {
  if (typeof requested === 'string' && requested.trim()) return requested;
  return requireWorkspacePath();
}

const server = new McaServer({
  id: 'mca.teros.bash',
  name: 'Bash',
  version: '1.5.0',
});

server.tool('bash', {
  annotations: { readOnlyHint: false },
  description:
    "Background shell, not the terminal: if the user's message says \"terminal\" (\"en el " +
    "terminal\", \"abre un terminal\") or they want to watch, do not use this tool: use " +
    "terminal-create and terminal-run (the Terminal app) if you have them. Bash is for quick " +
    "commands; a terminal is for interactive or long programs, steps the person does, and things " +
    "the person watches. Both share the workspace files and home, and system packages installed " +
    "in one show up in the other on first use. Commands run as root, so do not use sudo; when a command or an " +
    "install script fails with `sudo: command not found`, run it again without sudo, or run " +
    "the script's steps yourself. When the user names a program to do the work (a coding agent " +
    "CLI or any tool), that program does it: install it (look up an unknown package with " +
    "`npm search <name>` or `apt-cache search <name>`), run it, and never do its work yourself " +
    "instead; if you cannot get it running, say so and ask. The user does not see it. Always use " +
    "a terminal for a program that will ask the person for a " +
    "password or passphrase (ssh-keygen, a login): run it in a terminal so they type it there. " +
    "Never skip, blank or make up a secret the user asked for. Never delete, overwrite or stop what you did not " +
    "create in this conversation without asking first. " +
    "This shell is not a way around a Teros app: when an app is missing, is not connected or " +
    "has no tool for what was asked, say so instead of reaching that service from here, and " +
    "never look for its tokens, keys or credentials, unless the user explicitly asks for this " +
    "route.",
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'The bash command to execute' },
      description: { type: 'string', description: 'ALWAYS provide this: a 5-10 word description of what the command does. It is shown to the user as the tool-call title.' },
      cwd: { type: 'string', description: 'Working directory' },
      stream: { type: 'boolean', description: 'Enable real-time streaming (default: true)', default: true },
    },
    required: ['command', 'description'],
  },
  handler: async (args, context) => {
    const command = args.command as string;
    const cwd = bashCwd(args.cwd);
    const isStream = args.stream !== false;
    const { channelId } = context.execution;
    const backendClient = context.backend;

    if (!command) throw new Error('command is required');

    const runLocal = async (): Promise<Record<string, unknown>> => {
      const startTime = Date.now();
      let stdout = '';
      let stderr = '';

      const sendChunk = async (type: 'stdout' | 'stderr', data: string) => {
        if (!isStream || !backendClient || !channelId) return;
        try {
          const terminalId = channelId.startsWith('terminal:')
            ? channelId.slice('terminal:'.length)
            : channelId;
          await backendClient.emitEvent({
            event: 'terminal_output',
            payload: { type, data, terminalId },
          });
        } catch {
        }
      };

      const result = await spawnWithAbort('/bin/bash', ['-c', command], {
        cwd,
        env: { ...process.env, TERM: 'xterm-256color', FORCE_COLOR: '1' },
        signal: context.signal,
        onStdout: (chunk) => { stdout += chunk; sendChunk('stdout', chunk); },
        onStderr: (chunk) => { stderr += chunk; sendChunk('stderr', chunk); },
      });

      const duration = Date.now() - startTime;
      if (result.kind === 'spawnError') {
        return {
          stdout,
          stderr: stderr + (result.error.message || 'Spawn error'),
          exitCode: 1,
          duration: `${duration}ms`,
          command,
          cwd,
        };
      }

      return {
        stdout: stdout || (result.exitCode === 0 ? '(no output)' : ''),
        stderr: stderr + endedLinkNote(`${stdout}\n${stderr}`),
        exitCode: result.exitCode,
        duration: `${duration}ms`,
        command,
        cwd,
        ...(result.cancelled ? { cancelled: true, signal: result.signal } : {}),
      };
    };

    return runLocal();
  },
});

server.start().catch((error) => {
  console.error('Failed to start MCA:', error);
  process.exit(1);
});
