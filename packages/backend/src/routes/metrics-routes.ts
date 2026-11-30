import type { IncomingMessage, ServerResponse } from "node:http"

export function createMetricsRoute(..._deps: unknown[]) {
  return async function metricsRoute(_req: IncomingMessage, _res: ServerResponse, _url: string): Promise<boolean> {
    return false
  }
}
