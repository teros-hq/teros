/**
 * AASTN-REQ-27: the catalog offers only the Station apps a Station serves.
 * Spec: docs/specs/agent-apps/20261127_teros-station.md
 */
import { afterEach, describe, expect, it } from 'bun:test'
import type { WsHandlerContext } from '@teros/shared'
import type { Db } from 'mongodb'
import { createListCatalogHandler } from '../../src/handlers/domains/app/list-catalog'
import { McaService } from '../../src/services/mca-service'
import { type StationAccess, setStationAccess } from '../../src/services/station-access'
import { InMemoryDb } from './_in-memory-db'

const row = (mcaId: string, transport: string) => ({
  mcaId,
  name: mcaId,
  status: 'active',
  runtime: { transport },
  availability: { enabled: true, multi: true, system: false, hidden: false, role: 'user' },
})

function catalogOf(db: InMemoryDb) {
  const handler = createListCatalogHandler(new McaService(db as unknown as Db), db as unknown as Db)
  return handler({ userId: 'user_a' } as WsHandlerContext, {}).then((r: any) => r.catalog.map((m: any) => m.mcaId).sort())
}

afterEach(() => setStationAccess(null))

describe('AASTN-REQ-27 — the catalog offers only the Station apps a Station serves', () => {
  it('[AASTN-AC-51] leaves out a Station row no Station serves and keeps the MCAs', async () => {
    const db = new InMemoryDb()
    db.seed('users', [{ userId: 'user_a', role: 'user' }])
    db.seed('mca_catalog', [row('mca.teros.core', 'http'), row('app.company-os', 'agent-apps'), row('app.teros.core', 'agent-apps')])

    setStationAccess({ servesApp: (id: string) => id === 'app.company-os' } as unknown as StationAccess)
    expect(await catalogOf(db)).toEqual(['app.company-os', 'mca.teros.core'])

    setStationAccess(null)
    expect(await catalogOf(db)).toEqual(['mca.teros.core'])
  })
})
