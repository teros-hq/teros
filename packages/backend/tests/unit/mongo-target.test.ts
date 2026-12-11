import { describe, expect, it } from 'bun:test'
import { resolveMongoTarget } from '../../src/db/mongo-target'

describe('resolveMongoTarget', () => {
  it('[MONGO-AC-1] refuses a missing URI and a missing database name', () => {
    expect(() => resolveMongoTarget({})).toThrow(/MONGODB_URI/)
    expect(() => resolveMongoTarget({})).toThrow(/localhost:27017/)
    expect(() => resolveMongoTarget({ envUri: 'mongodb://mongo.internal:27017' })).toThrow(
      /MONGODB_DATABASE/,
    )
    expect(() => resolveMongoTarget({ envUri: 'mongodb://mongo.internal:27017' })).toThrow(/teros/)
  })

  it('[MONGO-AC-1] names a failed secret read', () => {
    expect(() => resolveMongoTarget({ secretError: 'database.json: Unexpected token' })).toThrow(
      /Could not read the Mongo secret: database.json: Unexpected token/,
    )
  })

  it('[MONGO-AC-1] uses the environment over the secret, and the secret when the environment is blank', () => {
    expect(
      resolveMongoTarget({
        envUri: 'mongodb://from-env:27017',
        envDatabase: 'from_env',
        secretUri: 'mongodb://from-secret:27017',
        secretDatabase: 'from_secret',
      }),
    ).toEqual({ uri: 'mongodb://from-env:27017', database: 'from_env' })

    expect(
      resolveMongoTarget({
        envUri: '  ',
        envDatabase: '',
        secretUri: ' mongodb://from-secret:27017 ',
        secretDatabase: ' from_secret ',
      }),
    ).toEqual({ uri: 'mongodb://from-secret:27017', database: 'from_secret' })
  })
})
