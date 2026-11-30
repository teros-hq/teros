import { describe, expect, it } from "vitest"
import { discoveryErrorText } from "./ModelStep"

const t = (key: string, params?: Record<string, unknown>) => `${key} ${JSON.stringify(params ?? {})}`
const raw = (url: string, last: string) =>
  `openai-compatible: could not discover models at ${url}/models and no config.model was provided. Last error: ${last}`

describe("discoveryErrorText", () => {
  it("[ONB-REQ-7] says the key was refused on 401", () => {
    expect(discoveryErrorText(raw("https://api.example.com/v1", 'HTTP 401 Unauthorized: {"error":"bad"}'), t)).toBe(
      'onboarding.endpointModels.discovery.auth {"url":"https://api.example.com/v1","status":"401"}',
    )
  })

  it("[ONB-REQ-7] points to the one-model option on 404 and on an empty list", () => {
    expect(discoveryErrorText(raw("http://h/v1", "HTTP 404 Not Found: {}"), t)).toContain("discovery.notFound")
    expect(discoveryErrorText(raw("http://h/v1", "/v1/models returned no entries"), t)).toContain("discovery.empty")
  })

  it("[ONB-REQ-7] says the address cannot be reached or did not answer", () => {
    expect(discoveryErrorText(raw("https://x.invalid/v1", "fetch failed"), t)).toContain("discovery.unreachable")
    expect(discoveryErrorText(raw("http://h/v1", "Request timeout after 10000ms: http://h/v1/models"), t)).toContain(
      "discovery.timeout",
    )
  })

  it("[ONB-REQ-7] keeps any other message as it is", () => {
    expect(discoveryErrorText("Anthropic API authentication failed (invalid API key)", t)).toBe(
      "Anthropic API authentication failed (invalid API key)",
    )
  })
})
