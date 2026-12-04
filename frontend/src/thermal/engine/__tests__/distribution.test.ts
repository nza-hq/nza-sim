/**
 * Brief 132 referee (a): hand calculations, fixed in validation/energyplus/132_distribution_spec.json before any run.
 *   A1  a declared store loss (BS EN 12897) in a room held at 20 °C: 486.7 kWh a year, ±0.5 %
 *   A2  the BS EN ISO 12241 pipe formula against BS 5422:2009 Table 17 (60 °C water, 15 °C still air)
 *   A3  a stated pipe loss in a room held at 21 °C: 1,279.0 kWh, ±0.5 %; the room's heating less cooling falls by it, ±1 %
 *   A4  a document without the new fields gives exactly today's numbers
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ModelDocument } from '../../schema/model'
import { REFEREE_OPTIONS, runModel } from '../model'
import { readDistribution, type ModelResults } from '../results'
import { pipeLossPerMetre, pipeU, storeUa } from '../distribution'
import { cooledRoomDocument } from './cooledRoom'
import { MOS, readMos } from './denver'

const SPEC = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../../validation/energyplus/132_distribution_spec.json'), 'utf8'))
const W = readMos(fs.readFileSync(MOS))

/** The cooled room's two rooms, both held at `c` every hour (heating and cooling at it), with a hot water system. */
function held(c: number, extra: (d: any) => void) {
  const { doc, lib } = cooledRoomDocument()
  const d: any = structuredClone(doc)
  for (const z of d.zones) z.setpoints = { ...z.setpoints, heat_c: c, cool_c: c }
  d.services.dhw.storage_setpoint_c = 60
  d.system_groups = [{ id: 'dhw', service: 'dhw', zones: [d.zones[0].id], enabled: true, share_pct: 100, source: 'electricity', efficiency_metric: 1 }]
  extra(d)
  return { doc: ModelDocument.parse(d), lib }
}
const net = (r: ModelResults, zi: number) => r.zones[zi].annual.heating_kwh - r.zones[zi].annual.cooling_kwh

describe('Brief 132 A1: a declared store loss', () => {
  const a = SPEC.hand.a1_store
  it('UA from BS EN 12897 (65/20 °C) and the year in a room held at 20 °C', () => {
    expect(storeUa({ declared_kwh_per_24h: a.declared_kwh_per_24h }).ua_w_per_k).toBeCloseTo(1.5 * 1000 / 24 / 45, 10)
    const { doc, lib } = held(a.room_c, (d) => { d.system_groups[0].store_loss = { loss: { declared_kwh_per_24h: a.declared_kwh_per_24h }, location: { kind: 'zone', zone_id: d.zones[0].id } } })
    const r = runModel(doc, W, lib, REFEREE_OPTIONS)
    const [e] = readDistribution(r)
    const hand = ((a.declared_kwh_per_24h * 1000) / 24 / 45) * (a.store_c - a.room_c) * W.hours.count / 1000
    expect(hand).toBeCloseTo(a.expect_kwh, 1)
    expect(Math.abs(e.kwh / hand - 1) * 100).toBeLessThanOrEqual(a.gate_pct)
    expect(e.method).toContain('BS EN 12897')
    // The room's balance carries it as its own line (Rule 9).
    const line = r.zones[0].breakdown.find((l) => l.term === 'store_loss_gains')!
    expect(line.kwh).toBeCloseTo(e.kwh, 6)
  })
})

describe('Brief 132 A2: BS EN ISO 12241 against BS 5422:2009 Table 17', () => {
  const t = SPEC.bs5422_table17
  const rows = t.rows.map((r: any) => ({
    od: r.od_mm,
    a: pipeLossPerMetre(r.od_mm, r.t17a_mm, t.conductivity_w_mk, t.emissivity, t.water_c, t.ambient_c).w_per_m / r.limit_w_m,
    b: pipeLossPerMetre(r.od_mm, r.t17b_mm, t.conductivity_w_mk, t.emissivity, t.water_c, t.ambient_c).w_per_m / r.limit17b_w_m,
  }))
  it('every row at its tabulated thickness meets the limit (≤ 1.02×), and 17A sits near it (≥ 0.80×)', () => {
    // eslint-disable-next-line no-console
    console.log('A2 ratio to limit (17A, 17B):', rows.map((r: any) => `${r.od}: ${r.a.toFixed(3)} ${r.b.toFixed(3)}`).join(' | '))
    for (const r of rows) {
      expect(r.a).toBeLessThanOrEqual(t.gate.max_ratio_to_limit)
      expect(r.b).toBeLessThanOrEqual(t.gate.max_ratio_to_limit)
      expect(r.a).toBeGreaterThanOrEqual(t.gate.min_ratio_17a)
    }
  })
  it('U\' is the per-metre loss over the temperature difference, rated in 20 °C air', () => {
    const u = pipeU({ water_c: 60, loss: { outside_diameter_mm: 22, insulation_mm: 25, conductivity_w_mk: 0.035, emissivity: 0.9 } })
    expect(u.w_per_m_k).toBeCloseTo(pipeLossPerMetre(22, 25, 0.035, 0.9, 60, 20).w_per_m / 40, 12)
    expect(u.method).toContain('BS EN ISO 12241')
  })
})

describe('Brief 132 A3: a stated pipe loss for a year', () => {
  const a = SPEC.hand.a3_pipe
  const pipe = (d: any) => {
    d.system_groups[0].pipework = [{ id: 'sec', location: { kind: 'zone', zone_id: d.zones[1].id }, length: { m: a.length_m }, water_c: a.water_c, loss: { w_per_m_k: a.w_per_m_k }, runs: 'continuous' }]
  }
  it('1,279.0 kWh, and the room needs that much less heating less cooling', () => {
    const base = held(a.room_c, () => {})
    const withPipe = held(a.room_c, pipe)
    const r0 = runModel(base.doc, W, base.lib, REFEREE_OPTIONS)
    const r1 = runModel(withPipe.doc, W, withPipe.lib, REFEREE_OPTIONS)
    const hand = a.w_per_m_k * a.length_m * (a.water_c - a.room_c) * W.hours.count / 1000
    expect(hand).toBeCloseTo(a.expect_kwh, 0)
    const [e] = readDistribution(r1)
    expect(Math.abs(e.kwh / hand - 1) * 100).toBeLessThanOrEqual(a.gate_pct)
    const fall = net(r0, 1) - net(r1, 1)
    expect(Math.abs(fall / hand - 1) * 100).toBeLessThanOrEqual(a.balance_gate_pct)
    // The other room, held too, is untouched.
    expect(net(r1, 0)).toBeCloseTo(net(r0, 0), 3)
    expect(e.useful_kwh).toBeGreaterThan(0)
    expect(e.useful_kwh).toBeLessThanOrEqual(e.kwh + 1e-9)
  })
  it('a run off season and on a schedule is hot only then', () => {
    const { doc, lib } = held(a.room_c, (d) => { pipe(d); d.system_groups[0].pipework[0].season_months = [1, 2] })
    const [e] = readDistribution(runModel(doc, W, lib, REFEREE_OPTIONS))
    expect(e.hours_hot).toBe(59 * 24)
    expect(e.kwh).toBeCloseTo(a.w_per_m_k * a.length_m * (a.water_c - a.room_c) * 59 * 24 / 1000, 3)
  })
  it('a run outdoors warms no room', () => {
    const { doc, lib } = held(a.room_c, (d) => { pipe(d); d.system_groups[0].pipework[0].location = { kind: 'outdoor' } })
    const r = runModel(doc, W, lib, REFEREE_OPTIONS)
    const [e] = readDistribution(r)
    let hand = 0
    for (let h = 0; h < W.hours.count; h++) hand += a.w_per_m_k * a.length_m * (a.water_c - W.hours.dry_bulb[h])
    expect(e.kwh).toBeCloseTo(hand / 1000, 6)
    expect(e.into_room_kwh).toBe(0)
    expect(r.zones.every((z) => !z.breakdown.some((l) => l.term === 'pipework_gains'))).toBe(true)
  })
  it('a pipe in a floating room warms it', () => {
    const free = (d: any) => { for (const z of d.zones) z.setpoints = { ...z.setpoints, heat_c: null, cool_c: null } }
    const b = held(a.room_c, free), p = held(a.room_c, (d) => { free(d); pipe(d) })
    const r0 = runModel(b.doc, W, b.lib, REFEREE_OPTIONS), r1 = runModel(p.doc, W, p.lib, REFEREE_OPTIONS)
    expect(r1.zones[1].annual.theta_air_c.mean).toBeGreaterThan(r0.zones[1].annual.theta_air_c.mean + 1)
    // Each room's balance closes with the pipe's line in it.
    expect(r1.zones[1].closure.max_wh).toBeLessThan(1e-3)
  })
})

describe('Brief 132 A4: nothing stated, nothing changes', () => {
  it('the same numbers bit for bit with and without an empty pipework list', () => {
    const { doc, lib } = held(21, () => {})
    const d2: any = structuredClone(doc)
    d2.system_groups[0].pipework = []
    d2.system_groups[0].store_loss = null
    const r0 = runModel(doc, W, lib, REFEREE_OPTIONS), r1 = runModel(ModelDocument.parse(d2), W, lib, REFEREE_OPTIONS)
    expect(r1.distribution).toBeUndefined()
    for (let zi = 0; zi < r0.zones.length; zi++) {
      expect(Array.from(r1.zones[zi].hourly.theta_air_c)).toEqual(Array.from(r0.zones[zi].hourly.theta_air_c))
      expect(Array.from(r1.zones[zi].hourly.heating_w)).toEqual(Array.from(r0.zones[zi].hourly.heating_w))
      expect(r1.zones[zi].breakdown).toEqual(r0.zones[zi].breakdown)
    }
  })
})
