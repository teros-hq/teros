export type HealthLevel = "ok" | "warn" | "critical";

export const LEVEL_LABELS: Record<HealthLevel, string> = {
  ok: "Healthy",
  warn: "Degraded",
  critical: "Critical",
};

const LEVEL_RANK: Record<HealthLevel, number> = { ok: 0, warn: 1, critical: 2 };

export function worseLevel(a: HealthLevel, b: HealthLevel): HealthLevel {
  return LEVEL_RANK[a] >= LEVEL_RANK[b] ? a : b;
}

export function worstLevel(levels: HealthLevel[]): HealthLevel {
  return levels.reduce<HealthLevel>((acc, l) => worseLevel(acc, l), "ok");
}

export type ModelClass = "reasoning" | "standard";

export type RateKind = "error" | "saturation" | "fallback" | "toolError" | "truncation" | "empty";

export function latencyLevel(
  _kind: "latency" | "ttft",
  _value: number | null,
  _modelId?: string,
): HealthLevel {
  return "ok";
}

export function rateLevel(_kind: RateKind, _fraction: number): HealthLevel {
  return "ok";
}

export const successLevel = (_fraction: number): HealthLevel => "ok";
export const feedbackLevel = (_fraction: number): HealthLevel => "ok";
