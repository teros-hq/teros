/**
 * A Session opened for an Installation the Teros directory has not read yet.
 *
 * The directory reads Teros's apps every few seconds, but Teros opens a
 * Session as soon as it creates an installation (a moved MCA's replacement is
 * created and called in the same agent turn). The vendored
 * `@agentapps/station` resolves an unknown `installationId` to the first App
 * it serves, so that Session would get another App's tools, and Teros keeps
 * the pooled Session. `refreshBeforeUnknownInstallation` reads the directory
 * again before a `session_open` that names an Installation it does not know.
 *
 * @spec AASTN-REQ-4
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import type { StationServer } from '@agentapps/station';

type HandleMessages = (req: IncomingMessage, res: ServerResponse, auth?: unknown) => Promise<void>;

async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  return Buffer.concat(chunks);
}

/** The installation a `session_open` body names, if any. */
export function openedInstallation(body: string): string | undefined {
  try {
    const message = JSON.parse(body) as { type?: unknown; installationId?: unknown };
    return message?.type === 'session_open' && typeof message.installationId === 'string'
      ? message.installationId
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Make `server` read the directory again (`refresh`) before it handles a
 * `session_open` for an id `known` does not recognise. Throws when the
 * vendored Station has no `handleMessages`, so a new vendoring that moves it
 * fails at start.
 *
 * @spec AASTN-REQ-4
 */
export function refreshBeforeUnknownInstallation(
  server: StationServer,
  known: (installationId: string) => boolean,
  refresh: () => Promise<void>,
): void {
  const target = server as unknown as { handleMessages?: HandleMessages };
  const handleMessages = target.handleMessages;
  if (typeof handleMessages !== 'function') {
    throw new Error('The vendored @agentapps/station has no handleMessages: new Installations cannot be read on open');
  }
  target.handleMessages = async function (this: unknown, req, res, auth) {
    const body = await bodyOf(req);
    const installationId = openedInstallation(body.toString());
    if (installationId !== undefined && !known(installationId)) {
      await refresh().catch((err) => console.error('[TerosStation] reading installations from Teros failed:', err));
    }
    // The body was read here: hand the Station a request that replays it.
    const replay = Object.assign(new PassThrough(), { headers: req.headers, method: req.method, url: req.url });
    replay.end(body);
    return handleMessages.call(this, replay as unknown as IncomingMessage, res, auth);
  };
}
