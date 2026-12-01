import type { ToolConfig } from '@teros/mca-sdk';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { postizFetch } from '../lib/postiz-client';
import { resolveConfig } from './_config';
import { requireNonEmpty } from '../lib/validation';

const VERSION = '1.0.0';
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB — generous, keeps the container memory sane

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
};

export interface UploadMediaOutput {
  media: unknown;
}

export const uploadMedia: ToolConfig<{ path: string; adjust?: boolean }, UploadMediaOutput> = {
  description:
    'Upload a file from the workspace volume to the Postiz media library (multipart POST /public/v1/upload). Returns the created media entry ({ id, name, path, ... }) — pass id+path to create-post as media. Poll media-status until the media is ready before posting.',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description:
          'Path of the file on the workspace volume (e.g. "/workspace/banner.png" or a relative path from /workspace).',
      },
      adjust: {
        type: 'boolean',
        description: 'Let Postiz adjust/normalize the media (default false).',
      },
    },
    required: ['path'],
  },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: false,
    openWorldHint: true,
  },
  handler: async (args, context) => {
    const raw = requireNonEmpty(args.path, 'path');
    // Accept absolute /workspace/... paths and relative ones.
    const abs = raw.startsWith('/') ? raw : `/workspace/${raw.replace(/^\/+/, '')}`;

    let buf: Buffer;
    try {
      buf = await readFile(abs);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'unknown error';
      throw new Error(`[BAD_REQUEST] Cannot read "${abs}" on the workspace volume: ${reason}`);
    }
    if (buf.length === 0) {
      throw new Error(`[BAD_REQUEST] "${abs}" is empty`);
    }
    if (buf.length > MAX_UPLOAD_BYTES) {
      throw new Error(
        `[BAD_REQUEST] "${abs}" is ${Math.round(buf.length / 1024 / 1024)} MB — over the 50 MB upload limit`,
      );
    }

    const ext = abs.slice(abs.lastIndexOf('.')).toLowerCase();
    const mime = MIME_BY_EXT[ext];
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buf)], mime ? { type: mime } : undefined), basename(abs));
    form.append('adjust', args.adjust === true ? 'true' : 'false');

    const config = await resolveConfig(context);
    const media = await postizFetch<unknown>('/public/v1/upload', {
      config,
      method: 'POST',
      form,
      timeoutMs: 120_000,
      signal: context.signal,
    });
    return { media };
  },
};
