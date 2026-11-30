export interface ModelPrice {
  input: number
  output: number
  cacheRead?: number
  source: string
}

export function lookupModelPrice(
  _provider: string | undefined,
  _modelId: string | undefined,
): ModelPrice | null {
  return null
}

export function lookupModelPriceAt(
  _provider: string | undefined,
  _modelId: string | undefined,
  _date: Date,
): ModelPrice | null {
  return null
}
