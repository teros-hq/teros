import type { Transport } from "./transport/types"

export class UserApi {
  constructor(private readonly transport: Transport) {}
}
