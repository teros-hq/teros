#!/usr/bin/env node
import { McaServer } from '@teros/mca-sdk';
import { kelifyTools, useApiKey } from '../tools/kelify.js';

type ToolContext = { getSystemSecrets: () => Promise<Record<string, string>> };

async function apiKeyOf(context: ToolContext): Promise<string> {
  const fromEnv = process.env.KELIFY_API_KEY;
  if (fromEnv) return fromEnv;
  const secrets = await context.getSystemSecrets();
  const key = secrets.KELIFY_API_KEY || secrets.APIKEY || secrets.apiKey;
  if (!key) throw new Error('Kelify API key not configured. Please configure KELIFY_API_KEY in system secrets.');
  return key;
}

const server = new McaServer({ id: 'mca.kelify', name: 'Kelify AI Property Search', version: '1.0.0' });

for (const { tool, handler } of kelifyTools) {
  server.tool(tool.name, {
    description: tool.description ?? '',
    parameters: tool.inputSchema as any,
    handler: async (args, context) => {
      useApiKey(await apiKeyOf(context as unknown as ToolContext));
      const result = await handler(args ?? {});
      if (result?.success === false) throw new Error(String(result.error));
      return result;
    },
  });
}

server.start();
