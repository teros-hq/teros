import { MongoServerError } from 'mongodb'

type Doc = Record<string, any>

function matchValue(actual: any, cond: any): boolean {
  if (cond !== null && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond)) {
    for (const [op, val] of Object.entries(cond)) {
      switch (op) {
        case '$in':
          if (!(val as any[]).some((v) => eq(actual, v))) return false
          break
        case '$nin':
          if ((val as any[]).some((v) => eq(actual, v))) return false
          break
        case '$ne':
          if (eq(actual, val)) return false
          break
        case '$lt':
          if (!(actual != null && actual < (val as any))) return false
          break
        case '$lte':
          if (!(actual != null && actual <= (val as any))) return false
          break
        case '$gt':
          if (!(actual != null && actual > (val as any))) return false
          break
        case '$gte':
          if (!(actual != null && actual >= (val as any))) return false
          break
        case '$exists':
          if ((actual !== undefined) !== (val as boolean)) return false
          break
        default:
          throw new Error(`InMemoryDb: unsupported operator ${op}`)
      }
    }
    return true
  }
  return eq(actual, cond)
}

function eq(a: any, b: any): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()
  return a === b
}

function matchDoc(doc: Doc, filter: Doc): boolean {
  for (const [key, cond] of Object.entries(filter)) {
    if (key === '$or') {
      if (!(cond as Doc[]).some((sub) => matchDoc(doc, sub))) return false
      continue
    }
    if (!matchValue(getPath(doc, key), cond)) return false
  }
  return true
}

export class InMemoryCollection {
  docs: Doc[] = []

  async findOne(filter: Doc = {}): Promise<Doc | null> {
    const found = this.docs.find((d) => matchDoc(d, filter))
    return found ? { ...found } : null
  }

  find(filter: Doc = {}) {
    const rows = this.docs.filter((d) => matchDoc(d, filter))
    let sorted = rows
    const api = {
      sort(spec: Doc) {
        const [[k, dir]] = Object.entries(spec)
        sorted = [...sorted].sort((a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0) * (dir as number))
        return api
      },
      skip(n: number) {
        sorted = sorted.slice(n)
        return api
      },
      limit(n: number) {
        sorted = sorted.slice(0, n)
        return api
      },
      async toArray() {
        return sorted.map((d) => ({ ...d }))
      },
      [Symbol.asyncIterator]() {
        let i = 0
        return {
          next: () =>
            Promise.resolve(
              i < sorted.length
                ? { value: { ...sorted[i++] }, done: false }
                : { value: undefined, done: true },
            ),
        }
      },
      async close() {},
    }
    return api
  }

  async insertOne(doc: Doc): Promise<{ insertedId: any }> {
    if (doc._id !== undefined && this.docs.some((d) => eq(d._id, doc._id))) {
      const err = new MongoServerError({ message: 'E11000 duplicate key error' })
      err.code = 11000
      throw err
    }
    this.docs.push({ ...doc })
    return { insertedId: doc._id }
  }

  async distinct(field: string, filter: Doc = {}): Promise<any[]> {
    const seen = new Set<any>()
    for (const d of this.docs) {
      if (matchDoc(d, filter) && d[field] !== undefined) seen.add(d[field])
    }
    return [...seen]
  }

  async updateOne(
    filter: Doc,
    update: Doc,
    opts: { upsert?: boolean } = {},
  ): Promise<{ matchedCount: number; modifiedCount: number; upsertedCount: number; upsertedId: any }> {
    const existing = this.docs.find((d) => matchDoc(d, filter))
    if (existing) {
      applyUpdate(existing, update, false)
      return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null }
    }
    if (opts.upsert) {
      const doc: Doc = {}
      for (const [k, v] of Object.entries(filter)) {
        if (typeof v !== 'object' || v instanceof Date) doc[k] = v
      }
      applyUpdate(doc, update, true)
      this.docs.push(doc)
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: doc._id }
    }
    return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0, upsertedId: null }
  }

  async updateMany(
    filter: Doc,
    update: Doc,
  ): Promise<{ matchedCount: number; modifiedCount: number }> {
    const matches = this.docs.filter((d) => matchDoc(d, filter))
    for (const d of matches) applyUpdate(d, update, false)
    return { matchedCount: matches.length, modifiedCount: matches.length }
  }

  async deleteMany(filter: Doc = {}): Promise<{ deletedCount: number }> {
    const before = this.docs.length
    this.docs = this.docs.filter((d) => !matchDoc(d, filter))
    return { deletedCount: before - this.docs.length }
  }

  async deleteOne(filter: Doc = {}): Promise<{ deletedCount: number }> {
    const idx = this.docs.findIndex((d) => matchDoc(d, filter))
    if (idx === -1) return { deletedCount: 0 }
    this.docs.splice(idx, 1)
    return { deletedCount: 1 }
  }

  async countDocuments(filter: Doc = {}): Promise<number> {
    return this.docs.filter((d) => matchDoc(d, filter)).length
  }

  async findOneAndUpdate(
    filter: Doc,
    update: Doc,
    opts: { upsert?: boolean; returnDocument?: 'before' | 'after' } = {},
  ): Promise<Doc | null> {
    const existing = this.docs.find((d) => matchDoc(d, filter))
    if (existing) {
      const before = { ...existing }
      applyUpdate(existing, update, false)
      return opts.returnDocument === 'before' ? before : { ...existing }
    }
    if (opts.upsert) {
      const doc: Doc = {}
      for (const [k, v] of Object.entries(filter)) {
        if (typeof v !== 'object' || v instanceof Date) doc[k] = v
      }
      applyUpdate(doc, update, true)
      this.docs.push(doc)
      return opts.returnDocument === 'before' ? null : { ...doc }
    }
    return null
  }

  aggregate(_pipeline: Doc[]) {
    return { async toArray() { return [] as Doc[] } }
  }
}

function getPath(doc: Doc, path: string): any {
  if (!path.includes('.')) return doc[path]
  return path.split('.').reduce((o: any, k) => (o == null ? undefined : o[k]), doc)
}

function setPath(doc: Doc, path: string, value: any): void {
  const keys = path.split('.')
  let o: Doc = doc
  for (const k of keys.slice(0, -1)) {
    o[k] = o[k] != null && typeof o[k] === 'object' ? { ...o[k] } : {}
    o = o[k]
  }
  o[keys[keys.length - 1]] = value
}

function unsetPath(doc: Doc, path: string): void {
  const keys = path.split('.')
  let o: Doc = doc
  for (const k of keys.slice(0, -1)) {
    if (o[k] == null || typeof o[k] !== 'object') return
    o[k] = { ...o[k] }
    o = o[k]
  }
  delete o[keys[keys.length - 1]]
}

function applyUpdate(doc: Doc, update: Doc, isInsert: boolean): void {
  if (update.$setOnInsert && isInsert) for (const [k, v] of Object.entries(update.$setOnInsert)) setPath(doc, k, v)
  if (update.$set) for (const [k, v] of Object.entries(update.$set)) setPath(doc, k, v)
  if (update.$inc) for (const [k, v] of Object.entries(update.$inc)) setPath(doc, k, (getPath(doc, k) ?? 0) + (v as number))
  if (update.$unset) for (const k of Object.keys(update.$unset)) unsetPath(doc, k)
}

export class InMemoryDb {
  private collections = new Map<string, InMemoryCollection>()

  collection(name: string): InMemoryCollection {
    let col = this.collections.get(name)
    if (!col) {
      col = new InMemoryCollection()
      this.collections.set(name, col)
    }
    return col
  }

  seed(name: string, docs: Doc[]): void {
    this.collection(name).docs.push(...docs.map((d) => ({ ...d })))
  }
}
