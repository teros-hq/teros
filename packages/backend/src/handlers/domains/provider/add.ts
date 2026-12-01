/**
 * provider.add — Add a new provider with credentials
 */

import type { Db } from "mongodb"
import type { WsHandlerContext } from "@teros/shared"
import { isProviderTypeAllowedInEdition } from "@teros/shared"
import { terosProviderAvailable } from "../../../models/providers/teros"
import { claimInstanceDefaultIfNone, instanceEdition } from "../../../services/instance-providers"
import type { ProviderService, TestResult, UserProviderRecord } from "../../../services/provider-service"
import { PROVIDER_TYPES_WITHOUT_SECRETS } from "../../../services/provider-service"
import { HandlerError } from "../../../ws-framework/WsRouter"

export const addDeadline = { ms: 25_000 }

function withinAddDeadline(tested: Promise<TestResult>, baseUrl: unknown): Promise<TestResult> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${typeof baseUrl === 'string' && baseUrl ? baseUrl : 'The provider'} did not answer within ${Math.ceil(addDeadline.ms / 1000)} seconds`)),
      addDeadline.ms,
    )
  })
  return Promise.race([tested, late]).finally(() => clearTimeout(timer))
}

interface AddProviderData {
  providerType: string
  displayName: string
  config?: Record<string, any>
  auth?: { apiKey?: string }
}

/**
 * All provider types accepted by the add handler.
 * Exported so other handlers (e.g. provider-commands.ts) can reuse this list
 * instead of maintaining their own copy.
 */
export const VALID_PROVIDER_TYPES = [
  'anthropic',
  'anthropic-oauth',
  'openai',
  'openai-codex-oauth',
  'openrouter',
  'google',
  'zhipu',
  'zhipu-coding',
  'ollama',
  'ollama-cloud',
  'minimax',
  'openai-compatible',
  'teros',
  'cloudflare',
  'fireworks',
  'together',
  'helmcode',
  'nan-builders',
].filter((type) => type !== 'teros' || terosProviderAvailable())

function sameAddress(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => (typeof v === "string" ? v.trim().replace(/\/+$/, "").toLowerCase() : "")
  return norm(a) === norm(b)
}

export async function findSameProvider(
  providerService: Pick<ProviderService, "listUserProviders" | "getProviderSecrets">,
  userId: string,
  providerType: string,
  config: Record<string, any> | undefined,
  apiKey: string | undefined,
): Promise<UserProviderRecord | null> {
  const mine = (await providerService.listUserProviders(userId)).filter(
    (p) => p.userId === userId && p.providerType === providerType && sameAddress(p.config?.baseUrl, config?.baseUrl),
  )
  for (const p of mine) {
    const secrets = await providerService.getProviderSecrets(userId, p.providerId).catch(() => null)
    if ((secrets?.apiKey ?? "") === (apiKey ?? "")) return p
  }
  return null
}

export function createAddProviderHandler(providerService: ProviderService, db?: Db) {
  return async function addProvider(ctx: WsHandlerContext, rawData: unknown) {
    const data = rawData as AddProviderData
    const { providerType, displayName, config, auth } = data

    if (!providerType || !displayName) {
      throw new HandlerError("INVALID_INPUT", "providerType and displayName are required")
    }

    if (!VALID_PROVIDER_TYPES.includes(providerType as any)) {
      throw new HandlerError("INVALID_PROVIDER_TYPE", `Invalid providerType: ${providerType}`)
    }

    // Edition gate (TER-EDITION): the local Ollama provider only exists in the
    // self-hosted edition — a cloud backend is a shared, CPU-only server nobody
    // owns, so running "local" models there is meaningless. Rejected BEFORE any
    // record is created so nothing inactive ever lands in user_providers.
    // ollama-cloud is unaffected: it is the supported Ollama path in every edition.
    if (!isProviderTypeAllowedInEdition(providerType)) {
      throw new HandlerError(
        "PROVIDER_NOT_AVAILABLE_IN_EDITION",
        `Provider type '${providerType}' (local Ollama daemon) is only available in the self-hosted edition. ` +
          `On Teros cloud, use the 'ollama-cloud' provider (hosted models, API key from ollama.com) instead.`,
      )
    }

    const existing = await findSameProvider(providerService, ctx.userId, providerType, config, auth?.apiKey)
    const provider =
      existing ??
      (await providerService.addProvider(ctx.userId, {
        providerType: providerType as any,
        displayName,
        config,
      }))

    const optionalKeyGiven = providerType === 'openai-compatible' && !!auth?.apiKey && !instanceEdition.isCloud()
    const credentialFree = PROVIDER_TYPES_WITHOUT_SECRETS.includes(providerType as any) && !optionalKeyGiven
    if (credentialFree || auth?.apiKey) {
      const selfHosted = !instanceEdition.isCloud()
      let testResult: TestResult
      try {
        const tested = (async () => {
          if (!credentialFree && !existing) {
            await providerService.setProviderSecrets(ctx.userId, provider.providerId, { apiKey: auth!.apiKey })
          }
          return providerService.testProvider(provider.providerId)
        })()
        testResult = selfHosted ? await withinAddDeadline(tested, config?.baseUrl) : await tested
        if (selfHosted && !testResult.ok) throw new Error(testResult.error || 'The provider did not answer')
      } catch (err) {
        if (!selfHosted) throw err
        if (!existing) await providerService.deleteProvider(provider.providerId)
        throw new HandlerError('PROVIDER_TEST_FAILED', err instanceof Error ? err.message : String(err))
      }
      if (selfHosted && db) await claimInstanceDefaultIfNone(db, ctx.userId, provider.providerId)
      console.log(
        credentialFree
          ? `[provider.add] Added credential-free provider ${provider.providerId} (${providerType})`
          : `[provider.add] Added provider ${provider.providerId} for user ${ctx.userId}`,
      )
      return {
        provider: {
          providerId: provider.providerId,
          providerType: provider.providerType,
          displayName: provider.displayName,
          status: provider.status,
          priority: provider.priority,
          test: testResult,
        },
      }
    }

    console.log(`[provider.add] Added provider ${provider.providerId} for user ${ctx.userId}`)
    return {
      provider: {
        providerId: provider.providerId,
        providerType: provider.providerType,
        displayName: provider.displayName,
        status: provider.status,
        priority: provider.priority,
      },
    }
  }
}
