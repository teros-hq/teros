import type { IncomingMessage, ServerResponse } from "http"
import type { Logger } from "pino"
import type { LatitudeSignalIndex } from "../services/latitude-signal-index.js"

export class LatitudeWebhookHandler {
  constructor(
    _index: LatitudeSignalIndex,
    _secret: string,
    _baseUrl: string | undefined,
    _log: Logger,
    _now: () => Date = () => new Date(),
  ) {}

  async handleRoute(_req: IncomingMessage, _res: ServerResponse, _url: string): Promise<boolean> {
    return false
  }
}
