/**
 * Brief 135 (a): the moisture balance against hand calculations (gates fixed in the brief before any result).
 *
 * A1 steady state: x_in = x_out + G/(ρ·q), within 0.1 %.
 * A2 latent cooling for a hot humid hour, held at 60 % RH: R = ρ·q·(x_out − x_max) + G, latent = R·h_g, within 0.5 %.
 */
import { describe, expect, it } from 'vitest'
import { rhoAir } from '../airflow'
import { hg, PEOPLE_LATENT_ASHRAE, pSat, rhPct, runMoisture, wAtRh, type MoistureInputs } from '../moisture'

/** The outdoor RH, %, that gives humidity ratio x at t (the inputs state the weather's RH, as the EPW does). */
const rhFor = (t: number, x: number) => rhPct(t, x, 101325)

const H = 200
const fill = (v: number) => new Float64Array(H).fill(v)
const P = 101325
const V = 20 * 2.5, q = 0.010
const latent = PEOPLE_LATENT_ASHRAE.seated_very_light_work.latent_w  // 45 W

function base(te: number, xo: number, room: number): MoistureInputs {
  const m = q * rhoAir(P, te, xo)
  return {
    hours: H, steps_per_hour: 4, between: 'hold', volume_m3: V, capacitance_multiplier: 1, pressure: fill(P), outdoor: { dry_bulb: fill(te), rh_pct: fill(rhFor(te, xo)) },
    theta_air: fill(room), paths: [{ line: 'mechanical_ventilation', id: 'v', kg_s: fill(m), recovery: 0 }],
    people_latent_w: fill(2 * latent), sources: [], dehumidify: null, dehumidify_hours: null, humidify: null, humidify_hours: null, coil: null, warmup_days: 0,
  }
}

export const MOISTURE_HAND: Record<string, number> = {}

describe('Brief 135 (a): moisture balance against hand calculations', () => {
  it('A1 steady state x_in = x_out + G/(ρ·q) within 0.1 %', () => {
    const xo = 0.006, room = 22
    const r = runMoisture(base(20, xo, room))
    const hand = xo + (2 * latent / hg(room)) / (rhoAir(P, 20, xo) * q)
    const got = r.w[H - 1]
    MOISTURE_HAND.a1_hand = hand; MOISTURE_HAND.a1_nza = got
    expect(Math.abs(got / hand - 1)).toBeLessThan(0.001)
    expect(r.closure_max_kg).toBeLessThan(1e-9)
    // RH from the same saturation pressure.
    expect(r.rh_pct[H - 1]).toBeCloseTo(rhPct(room, got, P), 10)
  })

  it('A2 latent cooling for a hot humid hour held at 60 % RH within 0.5 %', () => {
    const xo = 0.020, room = 24
    const inp = base(32, xo, room)
    inp.dehumidify = { kind: 'max_rh', rh: 0.6 }
    const r = runMoisture(inp)
    const pv = 0.6 * pSat(24)
    const xMax = (0.621945 * pv) / (P - pv)
    expect(wAtRh(24, 0.6, P)).toBeCloseTo(xMax, 12)
    const R = rhoAir(P, 32, xo) * q * (xo - xMax) + (2 * latent) / hg(24)
    const hand = R * hg(24)
    const got = r.latent_cooling_w[H - 1]
    MOISTURE_HAND.a2_x_max = xMax; MOISTURE_HAND.a2_hand_w = hand; MOISTURE_HAND.a2_nza_w = got
    expect(Math.abs(got / hand - 1)).toBeLessThan(0.005)
    expect(r.w[H - 1]).toBeCloseTo(xMax, 9)
    expect(r.closure_max_kg).toBeLessThan(1e-9)
  })

  it('humidification holds the floor, SHR gives latent = sensible·(1/SHR − 1), saturation is capped and shown', () => {
    const dry = base(0, 0.002, 21)
    dry.people_latent_w = null
    dry.humidify = { rh: 0.3 }
    const h = runMoisture(dry)
    expect(h.w[H - 1]).toBeCloseTo(wAtRh(21, 0.3, P), 9)
    const S = rhoAir(P, 0, 0.002) * q * (wAtRh(21, 0.3, P) - 0.002)
    expect(h.humidification_w[H - 1] / (S * hg(21)) - 1).toBeLessThan(1e-6)

    const s = base(32, 0.02, 24)
    s.dehumidify = { kind: 'shr', shr: 0.7, sensible_cooling_w: fill(1000) }
    const sr = runMoisture(s)
    expect(sr.latent_cooling_w[H - 1]).toBeCloseTo(1000 * (1 / 0.7 - 1), 6)

    const wet = base(10, 0.007, 10)
    wet.sources = [{ id: 'shower', kg_s: fill(2000 / 1000 / 3600) }]  // 2 kg/h
    const wr = runMoisture(wet)
    expect(wr.rh_pct[H - 1]).toBeCloseTo(100, 6)
    expect(wr.lines.find((l) => l.term === 'condensed_in_air')!.kg).toBeLessThan(0)
    expect(wr.closure_max_kg).toBeLessThan(1e-9)
  })

  it('the cooling coil (stated supply 13 °C): the steady room is the mix of outdoor air, coil air saturated at 13 °C and people', () => {
    const inp = base(32, 0.02, 24)
    inp.coil = { supply_c: 13, sensible_cooling_w: fill(2000) }
    const r = runMoisture(inp)
    const xs = wAtRh(13, 1, P), mo = q * rhoAir(P, 32, 0.02), G = (2 * latent) / hg(24)
    // ṁ_s from the room's own humidity (cp of moist air, EnergyPlus PsyCpAirFnW): solve the fixed point.
    let x = 0.012
    for (let i = 0; i < 50; i++) { const ms = 2000 / ((1004.84 + 1858.95 * x) * 11); x = (mo * 0.02 + ms * xs + G) / (mo + ms) }
    expect(Math.abs(r.w[H - 1] / x - 1)).toBeLessThan(1e-3)
    expect(r.latent_cooling_w[H - 1]).toBeGreaterThan(0)
    expect(r.closure_max_kg).toBeLessThan(1e-9)
  })
})
