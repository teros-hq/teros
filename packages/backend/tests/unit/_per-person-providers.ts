import { afterAll, beforeAll } from "bun:test"
import { instanceEdition } from "../../src/services/instance-providers"

export function perPersonProviders(): void {
  const real = instanceEdition.isCloud
  beforeAll(() => {
    instanceEdition.isCloud = () => true
  })
  afterAll(() => {
    instanceEdition.isCloud = real
  })
}
