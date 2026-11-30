export type CloudDirectoryUser = Record<never, never>

export type CloudDirectoryFields = Record<never, never>

export function emptyCloudDirectoryFields(): CloudDirectoryFields {
  return {}
}

export function collectCloudDirectoryFields(_users: Array<{ userId: string } & CloudDirectoryUser>): CloudDirectoryFields {
  return {}
}
