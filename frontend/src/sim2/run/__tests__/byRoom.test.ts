/**
 * Brief 128 P4 (P02): demand by room. byRoom joins the run's per-zone Summary to the plan's rooms on zone id, one row
 * per document zone (the loft included), copying the Summary's figures as it holds them and splitting nothing; toCsv
 * writes the rows so a spreadsheet reads every reference back intact.
 *
 * The figures come from a real run (buildDocument → simulate, Denver weather), not a made-up Summary, so the join is
 * tested against what the run seam actually returns.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import fixture from '../../geometry/__fixtures__/two_zones.plan.json'
import { defaultRoof } from '../../geometry/roof'
import { halveRoom } from '../../geometry/rooms'
import { ringArea, setRoomRef, upgradePlan, type Plan } from '../../geometry/plan'
import { buildDocument } from '../../geometry/toDocument'
import { MOS, readMos } from '../../../thermal/engine/__tests__/denver'
import { simulate, type Summary } from '../seam'
import { byRoom, CSV_COLUMNS, toCsv } from '../byRoom'

const W = readMos(readFileSync(MOS))
const WEATHER = { weather: W, file_name: 'denver.mos', station: 'Denver', sha256: W.sha256, source: 'local' as const }

/** Zone z1: one room, ref "R1". Zone z2: its room halved, two rooms "R2" and "R3". A cold gable roof: a loft zone with
 * no drawn rooms. */
function plan(): Plan {
  const base = upgradePlan((fixture as unknown as { plan: Plan }).plan)
  const roofType = base.fabric_types.find((t) => t.element === 'roof')!.id
  const h = halveRoom({ ...base, roof: { ...defaultRoof('gable'), loft_slope_type: roofType } }, 'r2')
  if ('why' in h) throw new Error(h.why)
  const added = h.plan.rooms.find((r) => r.id !== 'r1' && r.id !== 'r2')!.id
  let p = setRoomRef(h.plan, 'r1', 'R1')
  p = setRoomRef(p, 'r2', 'R2')
  p = setRoomRef(p, added, 'R3')
  return { ...p, rooms: p.rooms.map((r) => (r.id === 'r1' ? { ...r, source_key: 'passport-1' } : r)) }
}

const P = plan()
const built = buildDocument(P)
if (!built.ok) throw new Error(JSON.stringify(built))
const run = simulate(built.doc as never, { weather: WEATHER })
if (!run.ok) throw new Error(JSON.stringify(run.missing))
const S: Summary = run.summary

describe('Brief 128 P4: demand by room', () => {
  it('test 1: two zones, one room and two rooms; zone B lists R2; R3 and carries the Summary\'s figures exactly', () => {
    const rows = byRoom(P, S)
    const a = rows.find((r) => r.zone_id === 'z1')!
    const b = rows.find((r) => r.zone_id === 'z2')!
    // One row per document zone: z1, z2 and the loft.
    expect(rows.map((r) => r.zone_id)).toEqual(S.zones.map((z) => z.id))
    expect(rows.filter((r) => r.rooms_in_zone > 0)).toHaveLength(2)
    expect(a).toMatchObject({ rooms_in_zone: 1, refs: ['R1'], source_keys: ['passport-1'], note: null })
    expect(b.rooms_in_zone).toBe(2)
    expect(b.refs.join('; ')).toBe('R2; R3')
    expect(b.note).toBe('2 rooms share this zone; results are for the zone')
    const sb = S.zones.find((z) => z.id === 'z2')!
    expect(b.heating_demand_kwh).toBe(sb.heating_kwh)
    expect(b.cooling_demand_kwh).toBe(sb.cooling_kwh)
    expect(b.model_floor_m2).toBe(sb.floor_m2)
    expect(b.heating_demand_kwh).toBeGreaterThan(0)
    // The only arithmetic: the rooms' area, and demand ÷ it to one decimal place.
    const area = P.rooms.filter((r) => r.zone === 'z2').reduce((t, r) => t + ringArea(r.ring), 0)
    expect(b.floor_area_m2).toBe(area)
    expect(b.heating_demand_kwh_m2).toBe(Math.round((sb.heating_kwh / area) * 10) / 10)
  })

  it('test 2: the rows\' heating and cooling demand sum to the Summary\'s building totals (0.01 kWh)', () => {
    // The Summary's building heating and cooling are the sum over its zones (seam.test.ts checks heating against the
    // engine's zones), the loft's included, so every row's demand counts once.
    const rows = byRoom(P, S)
    const sum = (k: 'heating_demand_kwh' | 'cooling_demand_kwh') => rows.reduce((t, r) => t + (r[k] ?? 0), 0)
    expect(Math.abs(sum('heating_demand_kwh') - S.building.heating_kwh)).toBeLessThan(0.01)
    expect(Math.abs(sum('cooling_demand_kwh') - S.building.cooling_kwh)).toBeLessThan(0.01)
  })

  it('test 3: a zone the Summary has no entry for gives a row with blank figures; a zone with no rooms still gives a row', () => {
    const without = { zones: S.zones.filter((z) => z.id !== 'z1') }
    const rows = byRoom(P, without)
    const a = rows.find((r) => r.zone_id === 'z1')!
    expect(a).toBeDefined()
    expect(a.in_results).toBe(false)
    expect(a.refs).toEqual(['R1'])
    for (const k of ['heating_demand_kwh', 'cooling_demand_kwh', 'heating_demand_kwh_m2', 'model_floor_m2', 'heated'] as const) expect(a[k]).toBeNull()
    // No run at all: every zone with rooms, figures blank.
    expect(byRoom(P, null).map((r) => [r.zone_id, r.heating_demand_kwh])).toEqual([['z1', null], ['z2', null]])

    const loft = byRoom(P, S).find((r) => r.unconditioned)!
    expect(loft).toBeDefined()
    expect(loft).toMatchObject({ rooms_in_zone: 0, room_ids: [], refs: [], floor: null, floor_area_m2: null, heating_demand_kwh_m2: null, in_results: true })
    expect(loft.cooling_demand_kwh).toBe(S.zones.find((z) => z.id === loft.zone_id)!.cooling_kwh)
  })

  it('test 4: a reference with a comma or a quote reads back intact from the CSV; blanks stay blank; headers say demand', () => {
    const odd = 'Room "B", east wing'
    const p = setRoomRef(setRoomRef(P, 'r1', odd), 'r2', '12345-Z1-00-001, salle d’été')
    const rows = byRoom(p, { zones: S.zones.filter((z) => z.id !== 'z1') })
    const csv = toCsv(rows)
    // Read as the downloaded file's bytes (UTF-8, with its byte-order mark), as a spreadsheet opens it.
    expect(csv.startsWith('﻿')).toBe(true)
    const wb = XLSX.read(Buffer.from(csv, 'utf8'), { type: 'buffer', raw: true })
    const grid = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, raw: false, defval: '' })
    const head = grid[0]!.map(String)
    const col = (h: string) => head.indexOf(h)
    expect(head).toEqual(CSV_COLUMNS.map((c) => c.header))
    const byZone = Object.fromEntries(grid.slice(1).map((line) => [line[col('Zone id')], line]))
    expect(byZone.z1![col('Reference')]).toBe(odd)
    expect(byZone.z2![col('Reference')]).toBe(`12345-Z1-00-001, salle d’été; R3`)
    // z1 is not in this Summary: its demand cell is empty, not 0.
    expect(byZone.z1![col('Heating demand (kWh)')]).toBe('')
    expect(head).toContain('Heating demand (kWh)')
    expect(head.some((h) => /energy/i.test(h))).toBe(false)
  })
})
