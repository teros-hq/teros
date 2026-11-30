import type { Db } from "mongodb"
import type { UserService } from "../../../auth/user-service"

type UserListScope = { search?: string; status?: string; role?: string }

export async function loadUserBillingDetail(_db: Db, _userId: string): Promise<Record<string, never>> {
  return {}
}

export interface UserListBilling {
  constraint: { userIds?: string[]; excludeUserIds?: string[] }
  summaryCounts(userService: UserService, scope: UserListScope): Promise<Record<string, number>>
  rowsFor(ids: string[]): Promise<(userId: string) => Record<string, never>>
}

export async function loadUserListBilling(_db: Db, _rawData: unknown, _now: Date): Promise<UserListBilling> {
  return {
    constraint: {},
    summaryCounts: async () => ({}),
    rowsFor: async () => () => ({}),
  }
}
