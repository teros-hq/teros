import type { IncomingMessage, ServerResponse } from 'http'
import type { Db } from 'mongodb'
import type { Container } from '../container'

export function registerBillingServices(_container: Container): void {}

export async function seedBillingAtBoot(_db: Db, _fireworksApiKey: string | undefined): Promise<void> {}

export interface BillingWebhookRoute {
  handleRoute(req: IncomingMessage, res: ServerResponse, url: string): Promise<boolean>
}

export function createBillingWebhookRoute(_db: Db, _container: Container): BillingWebhookRoute | undefined {
  return undefined
}

export function billingMetricsSources(_container: Container): Record<string, never> {
  return {}
}

export function billingWsDeps(_container: Container): Record<string, never> {
  return {}
}

export function startBillingJobs(_container: Container): string[] {
  return []
}

export async function drainBillingJobs(_container: Container, _timeoutMs: number): Promise<void> {}
