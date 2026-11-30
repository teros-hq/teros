/**
 * Which Anthropic models accept `temperature`.
 *
 * The current generation (Opus 4.7 and later, Sonnet 5 and later, Haiku 5.5, Fable, Mythos)
 * answers HTTP 400 to a `temperature` it does not accept, so the adapters send it only to the
 * older models listed here; any other model, including one released later, runs at its default.
 */

/** Model-string prefixes of the Anthropic models that accept `temperature`. */
const ACCEPTS_TEMPERATURE = [
  'claude-3',
  'claude-haiku-4-5',
  'claude-sonnet-4-5',
  'claude-sonnet-4-6',
  'claude-sonnet-4-2', // claude-sonnet-4-20250514
  'claude-opus-4-1',
  'claude-opus-4-5',
  'claude-opus-4-6',
  'claude-opus-4-2', // claude-opus-4-20250514
] as const;

/** @spec ASAMP-REQ-1 @spec ASAMP-REQ-2 */
export function anthropicAcceptsTemperature(model: string): boolean {
  const id = model.trim().toLowerCase();
  return ACCEPTS_TEMPERATURE.some((prefix) => id.startsWith(prefix));
}

/**
 * The `temperature` part of a request body: the value when the model accepts it, nothing otherwise.
 * @spec ASAMP-REQ-1 @spec ASAMP-REQ-2
 */
export function anthropicTemperatureParam(model: string, temperature: number): { temperature?: number } {
  return anthropicAcceptsTemperature(model) ? { temperature } : {};
}
