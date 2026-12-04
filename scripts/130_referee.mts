/**
 * Brief 130 referee (b): Engine 2's heat pump curve against EnergyPlus's HeatPump:PlantLoop:EIR:Heating.
 *
 * Run from frontend/:  npx vite-node ../scripts/130_referee.mts <runs dir of 130_curve_referee.py>
 * Reads validation/energyplus/130_curve_spec.json, docs/audit/130/02_energyplus.json and <runs>/<case>/steps.json
 * (EnergyPlus's timestep heat, electricity, PLR, source and outlet temperatures; checked by sha256).
 * 1. Isolated: EnergyPlus's own timestep heat, source and outlet temperature through the engine's curve (plantCurves.ts
 *    resolveCurve + curveFuel), against EnergyPlus's electricity.
 * 2. Whole model: the cooled room with the heat pump as the west and east rooms' heating system (performance = the
 *    spec's table at the case's scale, flow 50 °C, the 120 referee's radiators), run and converted by Systems.
 * Gates as the spec (fixed before any run). Writes docs/audit/130/02_referee.json.
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ModelDocument } from '../frontend/src/thermal/schema/model'
import { REFEREE_OPTIONS, runModel } from '../frontend/src/thermal/engine/model'
import { runSystems, readSeasonalCop } from '../frontend/src/thermal/engine/systems'
import { curveCapW, curveFuel, resolveCurve } from '../frontend/src/thermal/engine/plantCurves'
import type { Weather } from '../frontend/src/thermal/engine/types'
import { cooledRoomDocument } from '../frontend/src/thermal/engine/__tests__/cooledRoom'
import { MOS, readMos } from '../frontend/src/thermal/engine/__tests__/denver'

const root = path.resolve(__dirname, '..')
const runsDir = process.argv[2]
const read = (p: string) => readFileSync(path.join(root, p))
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const SPEC_PATH = 'validation/energyplus/130_curve_spec.json'
const SPEC = JSON.parse(read(SPEC_PATH).toString())
const EP = JSON.parse(read('docs/audit/130/02_energyplus.json').toString())
if (EP.spec_sha256 !== sha(read(SPEC_PATH))) throw new Error('EnergyPlus results are of another spec')
const W = readMos(readFileSync(MOS))
if (EP.weather_mos_sha256 !== W.sha256) throw new Error('EnergyPlus ran on other weather')
const G = SPEC.gate
const pct = (a: number, b: number) => +((a / b - 1) * 100).toFixed(3)
const r4 = (v: number) => +v.toFixed(4)

const tableAt = (scale: number) => SPEC.table.map((p: any) => ({ ...p, capacity_kw: p.capacity_kw * scale }))
const performance = (scale: number) => ({ kind: 'heat_pump', points: tableAt(scale), library: null, flow_curve: null, source_c: null, delivers_to: 'water', min_modulation_ratio: SPEC.min_modulation_ratio, cd: SPEC.cd })
const hpGroup = (scale: number, zones: string[]) => ({ id: 'hp', service: 'heating', zones, enabled: true, share_pct: 100, source: 'ambient_air', efficiency_metric: null, design_flow_c: SPEC.flow_c, design_return_c: SPEC.return_c, performance: performance(scale) })

const out: Record<string, unknown> = {}
let pass = true
for (const [name, c] of Object.entries<any>(SPEC.cases)) {
  const ep = EP.runs[name]
  // ── 1. Isolated: EnergyPlus's steps through the engine's curve ──────────────────────────────────────────────
  const stepsBytes = readFileSync(path.join(runsDir, name, 'steps.json'))
  if (sha(stepsBytes) !== ep.steps_file_sha256) throw new Error(`${name}: steps.json is not the one EnergyPlus wrote`)
  const st = JSON.parse(stepsBytes.toString())
  const N = st.heat_w.length
  const hours = { count: N, dry_bulb: Float64Array.from(st.source_c) } as unknown as Weather['hours']
  const fake: any = { system_groups: [hpGroup(c.capacity_scale, ['west', 'east'])] }
  const a = resolveCurve(fake, 0, hours)
  if (!a.ok) throw new Error(JSON.stringify(a.issues))
  // EnergyPlus reads its EIR at the water's actual outlet temperature (Engineering Reference eq 16.498); the engine at the
  // run's flow (lower when short). So the engine's function is given EnergyPlus's outlet as the run's flow.
  const iso = curveFuel(a.curve, st.heat_w, st.outlet_c)
  let eE = 0, eG = 0, dSum = 0, dN = 0, dMax = 0
  for (let i = 0; i < N; i++) {
    eE += st.electricity_w[i]; eG += iso.fuel_w[i]
    if (!(st.heat_w[i] > G.cop_hours_min_output_frac * curveCapW(a.curve, i)) || !(st.electricity_w[i] > 0)) continue
    const d = Math.abs(iso.cop_h[i] / (st.heat_w[i] / st.electricity_w[i]) - 1)
    dSum += d; dN++; dMax = Math.max(dMax, d)
  }
  const isoElecPct = pct(eG, eE), isoCopPct = +((dSum / dN) * 100).toFixed(3)
  const isoOk = Math.abs(isoElecPct) <= G.isolated_annual_electricity_pct && isoCopPct <= G.isolated_step_cop_mean_abs_pct

  // ── 2. Whole model ───────────────────────────────────────────────────────────────────────────────────────────
  const { doc, lib } = cooledRoomDocument()
  const d: any = structuredClone(doc)
  const caps: Record<string, number> = SPEC.radiators
  d.system_groups = [hpGroup(c.capacity_scale, Object.keys(caps)), { id: 'ac', service: 'cooling', zones: ['middle'], enabled: true, share_pct: 100, source: 'electricity', efficiency_metric: 3 }]
  for (const z of d.zones) if (caps[z.id]) z.emitters = [{ id: `${z.id}_rad`, kind: 'radiator', count: 1, rated_output_w: caps[z.id], radiant_fraction: SPEC.radiant_fraction, system_group_id: 'hp', rated_flow_c: SPEC.flow_c, rated_return_c: SPEC.return_c, rated_room_c: SPEC.rated_room_c, exponent_n: SPEC.exponent_n }]
  const D = ModelDocument.parse(d)
  const r = runModel(D, W, lib, REFEREE_OPTIONS)
  const s = runSystems(D, r, W.hours)
  if (!s.ok) throw new Error(JSON.stringify(s.missing))
  const g = s.systems.groups.find((x) => x.id === 'hp')!
  const cv = s.systems.curves.find((x) => x.id === 'hp')!
  const plant = r.plants.find((p) => p.id === 'hp')!
  const wc = resolveCurve(D, 0, W.hours)
  if (!wc.ok) throw new Error('curve')
  const epHeat = ep.heat_pump.heat_mwh * 1000, epElec = ep.heat_pump.electricity_mwh * 1000
  const seasonalE = readSeasonalCop(s.systems, 'hp')!, seasonalP = epHeat / epElec
  let hSum = 0, hN = 0, hMax = 0
  const eh = g.fuel_w
  for (let h = 0; h < 8760; h++) {
    const qe = ep.hourly.heat_w[h], we = ep.hourly.electricity_w[h]
    const qg = plant.zones.reduce((acc, z) => acc + z.given_w[h], 0)
    const lim = G.cop_hours_min_output_frac * curveCapW(wc.curve, h)
    if (!(qe > lim && qg > lim && we > 0 && eh[h] > 0)) continue
    const dd = Math.abs((qg / eh[h]) / (qe / we) - 1)
    hSum += dd; hN++; hMax = Math.max(hMax, dd)
  }
  const seasonalPct = pct(seasonalE, seasonalP), elecPct = pct(g.fuel_kwh, epElec), hourlyPct = +((hSum / hN) * 100).toFixed(3)
  const rooms: Record<string, unknown> = {}
  let unmetOk = true
  for (const zid of Object.keys(caps)) {
    const z = r.zones.find((x) => x.zone_id === zid)!
    const p = ep.rooms[zid]
    const e = { heat_mwh: z.annual.heating_kwh / 1000, unmet_hours: z.annual.unmet_heating_hours ?? 0 }
    const tol = Math.max(G.unmet_hours_floor_h, (G.unmet_hours_pct / 100) * p.unmet_hours)
    const ok = Math.abs(e.unmet_hours - p.unmet_hours) <= tol
    if (name === 'short') unmetOk &&= ok
    rooms[zid] = { energyplus: { heat_mwh: r4(p.heat_mwh), unmet_hours: p.unmet_hours }, engine2: { heat_mwh: r4(e.heat_mwh), unmet_hours: e.unmet_hours }, heating_pct: pct(e.heat_mwh, p.heat_mwh), unmet_tolerance_h: +tol.toFixed(1), unmet_passes: ok }
  }
  const gates = {
    isolated: isoOk,
    seasonal_cop: Math.abs(seasonalPct) <= G.seasonal_cop_pct,
    annual_electricity: Math.abs(elecPct) <= G.annual_electricity_pct,
    hourly_cop: hourlyPct <= G.hourly_cop_mean_abs_pct,
    unmet_hours: name === 'short' ? unmetOk : null,
  }
  for (const v of Object.values(gates)) if (v === false) pass = false
  out[name] = {
    capacity_scale: c.capacity_scale,
    isolated: { steps: N, energyplus_electricity_kwh: r4(eE / ep.steps_per_hour / 1000), engine_curve_electricity_kwh: r4(eG / ep.steps_per_hour / 1000), electricity_pct: isoElecPct, steps_compared: dN, step_cop_mean_abs_pct: isoCopPct, step_cop_max_abs_pct: +(dMax * 100).toFixed(3) },
    whole: {
      energyplus: { heat_kwh: r4(epHeat), electricity_kwh: r4(epElec), seasonal_cop: r4(seasonalP), short_hours: ep.heat_pump.short_hours },
      engine2: { heat_kwh: r4(g.served_kwh), electricity_kwh: r4(g.fuel_kwh), seasonal_cop: r4(seasonalE), short_hours: plant.hours_short, hours_cycling: cv.hours_cycling, hours_outside_table: cv.hours_outside_table, cop_range: [cv.cop_min, cv.cop_max], method: cv.method },
      heat_pct: pct(g.served_kwh, epHeat), electricity_pct: elecPct, seasonal_cop_pct: seasonalPct, hours_compared: hN, hourly_cop_mean_abs_pct: hourlyPct, hourly_cop_max_abs_pct: +(hMax * 100).toFixed(3),
    },
    rooms, gates,
  }
}
const res = { source: 'scripts/130_referee.mts', spec_sha256: sha(read(SPEC_PATH)), energyplus_version: EP.energyplus_version, gate: G, passes: pass, cases: out }
writeFileSync(path.join(root, 'docs/audit/130/02_referee.json'), JSON.stringify(res, null, 1) + '\n')
console.log(JSON.stringify(res, null, 1))
