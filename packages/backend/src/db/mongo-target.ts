/**
 * Which MongoDB the backend connects to.
 *
 * `MONGODB_URI` and `MONGODB_DATABASE` override the `database` system secret.
 * A missing value is a startup error. Nothing substitutes `mongodb://localhost:27017`
 * or the database name `teros`.
 */

export interface MongoTarget {
  uri: string
  database: string
}

export interface MongoTargetInput {
  envUri?: string
  envDatabase?: string
  secretUri?: string
  secretDatabase?: string
  /** Set when reading the database secret threw. */
  secretError?: string
}

/**
 * @spec MONGO-REQ-1
 */
export function resolveMongoTarget(input: MongoTargetInput): MongoTarget {
  const secretError = input.secretError?.trim() ?? ''
  const uri = firstNonBlank(input.envUri, input.secretUri)
  const database = firstNonBlank(input.envDatabase, input.secretDatabase)

  if (!uri) {
    if (secretError) {
      throw new Error(
        `Could not read the Mongo secret: ${secretError}. The backend does not default to mongodb://localhost:27017.`,
      )
    }
    throw new Error(
      'Mongo URI is required. Set MONGODB_URI or the database secret uri. The backend does not default to mongodb://localhost:27017.',
    )
  }
  if (!database) {
    if (secretError && !firstNonBlank(input.envDatabase)) {
      throw new Error(
        `Could not read the Mongo secret: ${secretError}. The backend does not default the database name to teros.`,
      )
    }
    throw new Error(
      'Mongo database name is required. Set MONGODB_DATABASE or the database secret database. The backend does not default to teros.',
    )
  }
  return { uri, database }
}

function firstNonBlank(...values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = value?.trim() ?? ''
    if (trimmed) return trimmed
  }
  return ''
}
