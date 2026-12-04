/**
 * Brief 138: air between rooms, the hand-calculation referee (a1–a6 of docs/briefs/active/138_interzone-air.md).
 * Every expected number is worked here from the published formula, independently of interzone.ts.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ENGINE_CONSTANTS as K } from '../constants'
import { innerElement, type Layer } from '../elements'
import { buildInterzoneAir, buoyancyFlow, mixingRhoCp } from '../interzone'
import { REFEREE_OPTIONS, runModel } from '../model'
import { runNetwork, type NetworkElement, type NetworkInputs, type NetworkZone } from '../network'
import { ModelDocument } from '../../schema/model'
import { cooledRoomDocument } from './cooledRoom'
import { MOS, readMos } from './denver'

const g = 9.80665
const rel = (a: number, b: number) => Math.abs(a / b - 1)

describe('(a1) the door formula at a fixed ΔT, by hand', () => {
  // Rooms at 22 and 18 °C: ΔT 4 K, T̄ = 293.15 K.
  const dT = 4, Tm = 293.15
  it('door 0.9 × 2.1 m, Cd 0.6', () => {
    const hand = 0.6 * (0.9 / 3) * Math.sqrt((g * 2.1 ** 3 * dT) / Tm)  // = 0.18·√(9.80665·9.261·4/293.15) m³/s
    expect(hand).toBeCloseTo(0.18 * Math.sqrt(1.239268), 4)
    expect(rel(buoyancyFlow(0.6, 0.9, 2.1, dT, Tm), hand)).toBeLessThan(1e-12)
    expect(rel(buoyancyFlow(0.6, 0.9, 2.1, -dT, Tm), hand)).toBeLessThan(1e-12)  // the same volume each way
  })
  it('grille 0.1 m² free area, 0.3 m high (W = A/H), and open link 4 × 2.7 m', () => {
    const grille = 0.6 * ((0.1 / 0.3) / 3) * Math.sqrt((g * 0.3 ** 3 * dT) / Tm)
    expect(rel(buoyancyFlow(0.6, 0.1 / 0.3, 0.3, dT, Tm), grille)).toBeLessThan(1e-12)
    const link = 0.6 * (4 / 3) * Math.sqrt((g * 2.7 ** 3 * dT) / Tm)
    expect(rel(buoyancyFlow(0.6, 4, 2.7, dT, Tm), link)).toBeLessThan(1e-12)
  })
  it('heat = ρ·c_p·Q·ΔT, ρ·c_p of moist air at the rooms\' mean temperature', () => {
    const p = 101325, w = 0.007, t = 20
    const rho = p / (287 * (t + 273.15) * (1 + 1.6077687 * w)), cp = 1004.84 + 1858.95 * w
    expect(rel(mixingRhoCp(22, 18, p, w), rho * cp)).toBeLessThan(1e-12)
    const Q = 0.6 * 0.3 * Math.sqrt((g * 2.1 ** 3 * dT) / Tm)
    const heat = rho * cp * Q * dT  // W from the warm room to the cool one
    expect(heat).toBeGreaterThan(900)
    expect(heat).toBeLessThan(1000)
  })
  it('the document reader gives each link ρ·c_p·Q at the hour\'s pressure and humidity, × open fraction × schedule', () => {
    const weather = readMos(fs.readFileSync(MOS))
    const { doc } = cooledRoomDocument()
    const d = ModelDocument.parse({
      ...doc,
      profiles: [{ id: 'half', kind: 'schedule', day_types: { weekday: Array(24).fill(0.5), saturday: Array(24).fill(0.5), sunday: Array(24).fill(0.5) } }],
      interzone_air: [
        { id: 'door', kind: 'door', zone_a: 'west', zone_b: 'middle', width_m: 0.9, height_m: 2.1, cd: 0.6, open_fraction: 0.8, hours_ref: 'half', transfer: null },
        { id: 'tr', kind: 'transfer', zone_a: 'middle', zone_b: 'east', transfer: { from_zone: 'east', flow_ls: 50, hours_ref: 'always_on', balance: 'returns' } },
      ],
    })
    const iz = buildInterzoneAir(d, weather, { mech: null, weather_driven: false })!
    expect(iz.links.map((l) => [l.from, l.to])).toEqual([[0, 1], [1, 0], [2, 1], [1, 2]])
    const gv = new Float64Array(4)
    iz.at(100, 1, [22, 18, 30], gv, 0)
    const p = weather.hours.pressure[100]
    const pv = 610.94 * Math.exp((17.625 * weather.hours.dew_point[100]) / (weather.hours.dew_point[100] + 243.04))
    const w = (0.621945 * pv) / (p - pv)
    const rc = (ta: number, tb: number) => (p / (287 * ((ta + tb) / 2 + 273.15) * (1 + 1.6077687 * w))) * (1004.84 + 1858.95 * w)
    const Q = 0.6 * ((0.9 * 0.8 * 0.5) / 3) * Math.sqrt((g * 2.1 ** 3 * 4) / 293.15)
    expect(rel(gv[0], rc(22, 18) * Q)).toBeLessThan(1e-12)
    expect(gv[1]).toBe(gv[0])
    expect(rel(gv[2], rc(18, 30) * 0.05)).toBeLessThan(1e-12)
    expect(gv[3]).toBe(gv[2])
  })
})

// ── Network-level two rooms (the Brief 104 multizone fixture's shape) ─────────────────────────────────────────────
const BLOCK: Layer[] = [
  { kind: 'Material', thickness: 0.012, conductivity: 0.16, density: 950, specific_heat: 840 },
  { kind: 'Material', thickness: 0.1, conductivity: 0.51, density: 1400, specific_heat: 1000 },
  { kind: 'Material', thickness: 0.012, conductivity: 0.16, density: 950, specific_heat: 840 },
]
const R_BLOCK = 0.012 / 0.16 + 0.1 / 0.51 + 0.012 / 0.16
const HC = K.h_ci_horizontal
function inputs(H: number, zones: Partial<NetworkZone>[], elements: NetworkElement[], warmup = 60): NetworkInputs {
  const zero = new Float64Array(H)
  return {
    zones: zones.map((z) => ({
      air_capacity_j_per_k: 1e4, bridging_w_per_k: 0, ventilation_w_per_k: zero, solar_transmitted_w: zero, solar_beam_w: null,
      other_gains: null, setpoints: { heat_c: null, cool_c: null }, initial_c: 15, ...z,
    })),
    elements, hours: H, theta_e: zero, theta_ground: 10, control: 'air', hc_convective_fraction: 1, solar_convective_fraction: 0, warmup_days: warmup,
  }
}
const inner = (id: string, area: number, zone_a: number, zone_b: number, H: number): NetworkElement => ({
  element: innerElement({ id, area_m2: area, tilt_deg: 90, layers: BLOCK, path: id }), zone_a, zone_b,
  solar_absorbed_w_per_m2: new Float64Array(H), inside_solar_absorptance: 0.6, inside_solar_absorptance_b: 0.6,
})
const last = (a: Float64Array) => a[a.length - 1]
const RC = 1200  // J/m³K, fixed in these network tests so the hand balance is exact

describe('(a2) two rooms, steady, with a door', () => {
  it('room A held at 20 °C, room B free losing 30 W/K to 0 °C: B settles on the hand balance', () => {
    const H = 48, A = 15, Hout = 30
    const k = 0.6 * (0.9 / 3) * Math.sqrt(g * 2.1 ** 3)  // Cd·W/3·√(g·H³)
    const inp = inputs(H, [{ setpoints: { heat_c: 20, cool_c: 20 } }, { bridging_w_per_k: Hout }], [inner('p', A, 1, 0, H)])
    inp.interzone_air = {
      links: [{ from: 0, to: 1 }, { from: 1, to: 0 }],
      at: (_h, _f, t, gv) => { const q = k * Math.sqrt(Math.abs(t[0] - t[1]) / ((t[0] + t[1]) / 2 + 273.15)); gv[0] = RC * q; gv[1] = RC * q },
    }
    const r = runNetwork(inp)
    // By hand: UA_p·(20 − T) + ρc·k·√((20 − T)/T̄)·(20 − T) = H_out·T, solved by bisection.
    const UA = 1 / (1 / (HC * A) + R_BLOCK / A + 1 / (HC * A))
    const door = (T: number) => RC * k * Math.sqrt((20 - T) / ((20 + T) / 2 + 273.15)) * (20 - T)
    let lo = 0, hi = 20
    for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (UA * (20 - m) + door(m) - Hout * m > 0) lo = m; else hi = m }
    const tB = (lo + hi) / 2
    expect(Math.abs(last(r.zones[1].theta_air) - tB)).toBeLessThan(1e-6)
    expect(rel(last(r.zones[0].heating_w), UA * (20 - tB) + door(tB))).toBeLessThan(1e-6)
    expect(rel(last(r.zones[1].terms.interzone_air_w!), door(tB))).toBeLessThan(1e-6)
    expect(rel(-last(r.zones[0].terms.interzone_air_w!), door(tB))).toBeLessThan(1e-6)
    for (const z of r.zones) expect(Math.max(...z.closure_wh)).toBeLessThanOrEqual(1e-6)
  })
})

describe('(a3) two rooms, steady, with a stated transfer and no door', () => {
  it('50 l/s from A (held at 20 °C) into B: linear, by hand', () => {
    const H = 48, A = 15, Hout = 30, q = 0.05
    const inp = inputs(H, [{ setpoints: { heat_c: 20, cool_c: 20 } }, { bridging_w_per_k: Hout }], [inner('p', A, 1, 0, H)])
    inp.interzone_air = { links: [{ from: 0, to: 1 }], at: (_h, _f, _t, gv) => { gv[0] = RC * q } }
    const r = runNetwork(inp)
    const UA = 1 / (1 / (HC * A) + R_BLOCK / A + 1 / (HC * A))
    const tB = ((UA + RC * q) * 20) / (UA + RC * q + Hout)
    expect(Math.abs(last(r.zones[1].theta_air) - tB)).toBeLessThan(1e-6)
    // A's balance is unchanged by the transfer (its air leaves at its own temperature): heating is the partition's only.
    expect(rel(last(r.zones[0].heating_w), UA * (20 - tB))).toBeLessThan(1e-6)
    expect(rel(last(r.zones[1].terms.interzone_air_w!), RC * q * (20 - tB))).toBeLessThan(1e-6)
    expect(last(r.zones[0].terms.interzone_air_w!)).toBe(0)
    for (const z of r.zones) expect(Math.max(...z.closure_wh)).toBeLessThanOrEqual(1e-6)
  })
})

describe('(a7) review M2: a transfer drawn by the receiving room\'s extract fan, its make-up air from the source room', () => {
  it('50 l/s from A (held at 20 °C) into B, B extracting 100 l/s: by hand, and the building balances', () => {
    const H = 48, A = 15, Hout = 30, q = 0.05, ex = 0.1
    // What model.ts gives the network: A's conductance to outdoor air +ρc·q (make-up), B's its fan's less ρc·q.
    const inp = inputs(H, [
      { setpoints: { heat_c: 20, cool_c: 20 }, ventilation_w_per_k: new Float64Array(H).fill(RC * q) },
      { bridging_w_per_k: Hout, ventilation_w_per_k: new Float64Array(H).fill(RC * (ex - q)) },
    ], [inner('p', A, 1, 0, H)])
    inp.interzone_air = { links: [{ from: 0, to: 1 }], at: (_h, _f, _t, gv) => { gv[0] = RC * q } }
    const r = runNetwork(inp)
    const UA = 1 / (1 / (HC * A) + R_BLOCK / A + 1 / (HC * A))
    const tB = ((UA + RC * q) * 20) / (UA + RC * q + Hout + RC * (ex - q))
    expect(Math.abs(last(r.zones[1].theta_air) - tB)).toBeLessThan(1e-6)
    expect(rel(last(r.zones[0].heating_w), UA * (20 - tB) + RC * q * 20)).toBeLessThan(1e-6)
    // The building: outdoor air enters (q into A, ex − q into B) and the fan's ex leaves at θ_B, so A's heating is
    // B's fabric loss and ρc·ex·θ_B, nothing more (no heat made from nothing).
    expect(rel(last(r.zones[0].heating_w), Hout * tB + RC * ex * tB)).toBeLessThan(1e-6)
    for (const z of r.zones) expect(Math.max(...z.closure_wh)).toBeLessThanOrEqual(1e-6)
  })
})

describe('(a5) stability: a large open-plan link at one step an hour', () => {
  it('two free rooms of 30 m³, one 10 K warmer, joined by a 6 × 2.7 m opening: the difference decays and never changes sign', () => {
    const H = 72
    const k = 0.6 * (6 / 3) * Math.sqrt(g * 2.7 ** 3)
    const C = K.rho_c_air * 30
    const inp = inputs(H, [{ air_capacity_j_per_k: C, initial_c: 25 }, { air_capacity_j_per_k: C, initial_c: 15 }], [inner('p', 0.01, 1, 0, H)], 0)
    inp.interzone_air = {
      links: [{ from: 0, to: 1 }, { from: 1, to: 0 }],
      at: (_h, _f, t, gv) => { const q = k * Math.sqrt(Math.abs(t[0] - t[1]) / ((t[0] + t[1]) / 2 + 273.15)); gv[0] = RC * q; gv[1] = RC * q },
    }
    const r = runNetwork(inp)
    let prev = 10
    for (let h = 0; h < H; h++) {
      const d = r.zones[0].theta_air[h] - r.zones[1].theta_air[h]
      expect(d).toBeGreaterThanOrEqual(0)
      expect(d).toBeLessThanOrEqual(prev + 1e-12)
      prev = d
    }
    for (const z of r.zones) expect(Math.max(...z.closure_wh)).toBeLessThanOrEqual(1e-6)
  })
})

describe('(a4, a6) the cooled room with a door and a transfer: closure, cancellation, regression', () => {
  const weather = readMos(fs.readFileSync(MOS))
  const { doc, lib } = cooledRoomDocument()
  const withAir = ModelDocument.parse({
    ...doc,
    interzone_air: [
      { id: 'door', kind: 'door', zone_a: 'west', zone_b: 'middle', width_m: 0.9, height_m: 2.1, cd: 0.6, open_fraction: 1, hours_ref: 'always_on', transfer: null },
      { id: 'tr', kind: 'transfer', zone_a: 'middle', zone_b: 'east', transfer: { from_zone: 'east', flow_ls: 50, hours_ref: 'always_on', balance: 'returns' } },
    ],
  })
  const r = runModel(withAir, weather, lib, REFEREE_OPTIONS)
  const line = (zi: number, id: string) => r.zones[zi].breakdown.find((l) => l.term === 'interzone_air' && l.opening_id === id)!
  it('every zone closes (runModel checks each hour and the breakdown sum) with the method label', () => {
    for (const z of r.zones) expect(z.closure.max_wh).toBeLessThanOrEqual(1)
    expect(r.zones[0].interzone_air!.method.buoyancy).toMatch(/Brown and Solvason/)
    expect(r.zones[1].interzone_air!.openings.map((o) => o.id)).toEqual(['door', 'tr'])
  })
  it('the door\'s two lines cancel; so do a returning transfer\'s', () => {
    expect(Math.abs(line(0, 'door').kwh + line(1, 'door').kwh)).toBeLessThan(1e-6 * Math.abs(line(0, 'door').kwh))
    expect(Math.abs(line(0, 'door').kwh)).toBeGreaterThan(1)
    expect(Math.abs(line(1, 'tr').kwh)).toBeGreaterThan(1)
    expect(Math.abs(line(1, 'tr').kwh + line(2, 'tr').kwh)).toBeLessThan(1e-6 * Math.abs(line(1, 'tr').kwh))
  })
  it('a document without openings and one with an empty list run identically', () => {
    const a = runModel(doc, weather, lib, REFEREE_OPTIONS)
    const b = runModel(ModelDocument.parse({ ...doc, interzone_air: [] }), weather, lib, REFEREE_OPTIONS)
    a.zones.forEach((z, i) => {
      expect(Array.from(b.zones[i].hourly.heating_w)).toEqual(Array.from(z.hourly.heating_w))
      expect(Array.from(b.zones[i].hourly.cooling_w)).toEqual(Array.from(z.hourly.cooling_w))
      expect(b.zones[i].breakdown).toEqual(z.breakdown)
      expect(b.zones[i].interzone_air).toBeUndefined()
    })
  })
  it('refusals name the path', () => {
    const bad = (o: object) => () => runModel(ModelDocument.parse({ ...doc, interzone_air: [o] }), weather, lib, REFEREE_OPTIONS)
    expect(bad({ id: 'd', kind: 'door', zone_a: 'west', zone_b: 'middle', width_m: 0.9, height_m: 2.1, open_fraction: 1, hours_ref: 'always_on' })).toThrow(/interzone_air\[0\]\.cd/)
    expect(bad({ id: 'd', kind: 'door', zone_a: 'west', zone_b: 'middle', width_m: 0.9, height_m: 2.1, cd: 0.6, hours_ref: 'always_on' })).toThrow(/interzone_air\[0\]\.open_fraction/)
    expect(bad({ id: 'd', kind: 'door', zone_a: 'west', zone_b: 'middle', width_m: 0.9, height_m: 2.1, cd: 0.6, open_fraction: 1 })).toThrow(/interzone_air\[0\]\.hours_ref/)
    expect(bad({ id: 'g', kind: 'grille', zone_a: 'west', zone_b: 'middle', height_m: 0.3, cd: 0.6, open_fraction: 1, hours_ref: 'always_on' })).toThrow(/interzone_air\[0\]\.free_area_m2/)
    expect(bad({ id: 't', kind: 'transfer', zone_a: 'west', zone_b: 'middle', transfer: { from_zone: 'east', flow_ls: 10, hours_ref: 'always_on', balance: 'returns' } })).toThrow(/interzone_air\[0\]\.transfer\.from_zone/)
    expect(bad({ id: 'd', kind: 'door', zone_a: 'west', zone_b: 'nowhere', width_m: 0.9, height_m: 2.1, cd: 0.6, open_fraction: 1, hours_ref: 'always_on' })).toThrow(/interzone_air\[0\]\.zone_b/)
  })
})

describe('(a8) review M2 in the run: make-up air lines close the building; refusals', () => {
  const weather = readMos(fs.readFileSync(MOS))
  const { doc, lib } = cooledRoomDocument()
  const opts = { ...REFEREE_OPTIONS, ventilation: 'document' as const }
  const fan = (ls: number) => ({ id: 'fan', kind: 'mev', enabled: true, flow_rate: ls, flow_rate_basis: 'constant', recovery_sensible_pct: null, control_schedule_ref: 'always_on', legacy_v25: null })
  const withFan = (ls: number, tr: object | null) => ModelDocument.parse({
    ...doc,
    zones: doc.zones.map((z) => (z.id === 'middle' ? { ...z, ventilation: [fan(ls)] } : z)),
    ...(tr ? { interzone_air: [tr] } : {}),
  })
  const tr = (balance?: string) => ({ id: 'tr', kind: 'transfer', zone_a: 'east', zone_b: 'middle', transfer: { from_zone: 'east', flow_ls: 60, hours_ref: 'always_on', ...(balance ? { balance } : {}) } })
  const r = runModel(withFan(100, tr('receiver_extract')), weather, lib, opts)
  const sumOf = (term: string) => r.zones.reduce((s, z) => s + z.breakdown.filter((l) => l.term === term).reduce((a, l) => a + l.kwh, 0), 0)
  const mu = (zi: number) => r.zones[zi].breakdown.find((l) => l.term === 'transfer_make_up' && l.opening_id === 'tr')!.kwh
  it('every zone closes; the source takes make-up air, the receiver that much less; the building\'s sum is zero', () => {
    for (const z of r.zones) expect(z.closure.max_wh).toBeLessThanOrEqual(1)
    expect(mu(2)).toBeLessThan(-1)  // east, the source: heat lost to its outdoor make-up air
    expect(mu(1)).toBeGreaterThan(1)  // middle, the receiver: its fan draws that much less from outdoors
    expect(Math.abs(sumOf('interzone_air') + sumOf('transfer_make_up'))).toBeLessThan(1e-6 * Math.abs(mu(2)))
    expect(r.zones[1].interzone_air!.method.make_up).toMatch(/make-up/i)
  })
  it('the same with outdoor air\'s heat capacity (the app\'s option): the transfer and its make-up air share one ρ·c_p', () => {
    const ro = runModel(withFan(100, tr('receiver_extract')), weather, lib, { ...opts, air_heat_capacity: 'outdoor' })
    const sum = (term: string) => ro.zones.reduce((s, z) => s + z.breakdown.filter((l) => l.term === term).reduce((a, l) => a + l.kwh, 0), 0)
    for (const z of ro.zones) expect(z.closure.max_wh).toBeLessThanOrEqual(1)
    expect(Math.abs(sum('interzone_air') + sum('transfer_make_up'))).toBeLessThan(1e-6 * Math.abs(sum('interzone_air')))
    expect(Math.abs(sum('interzone_air'))).toBeGreaterThan(1)
  })
  it('refusals name the path', () => {
    const run = (d: ModelDocument, o: typeof opts | typeof REFEREE_OPTIONS = opts) => () => runModel(d, weather, lib, o)
    expect(run(withFan(100, tr()))).toThrow(/interzone_air\[0\]\.transfer\.balance: required/)
    expect(run(ModelDocument.parse({ ...doc, interzone_air: [tr('receiver_extract')] }))).toThrow(/interzone_air\[0\]\.transfer\.balance: room "middle" must have extract fans/)
    expect(run(withFan(50, tr('receiver_extract')))).toThrow(/hour 0 they draw 50\.0 l\/s, the transfers 60\.0 l\/s/)
    expect(run(withFan(100, tr('receiver_extract')), REFEREE_OPTIONS)).toThrow(/interzone_air\[0\]\.transfer\.balance: .*options\.ventilation 'document'/)
    expect(() => buildInterzoneAir(withFan(100, tr('receiver_extract')), weather, { mech: [], weather_driven: true })).toThrow(/interzone_air\[0\]\.transfer\.balance: .*weather-driven/)
  })
})
