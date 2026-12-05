/**
 * Student tower stress test (3 Dec 2026): runs "Calder Court" (example_student_tower_plan.mts) at one level of the
 * workspace's "Results include" (fabric, spaces, systems), with options, through the instant estimate, the 15-minute
 * run and, if asked, EnergyPlus. Writes one JSON per run with the headline numbers, the balance, per-zone hourly
 * operative temperatures (for the overheating checks) and timings.
 *
 * Run from frontend/:
 *   npx vite-node ../scripts/student_tower_run.mts <weather.epw> <out.json> <level> [<options JSON>] [ep]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { ModelDocument } from '../frontend/src/thermal/schema/model'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { instantEstimate, levelDocument, runOptionsFor, simulate, type Level } from '../frontend/src/sim2/run/seam'
import { energyPlusInput, energyPlusSummary } from '../frontend/src/sim2/run/energyplus'
// @ts-expect-error plain JS module
import { runEnergyPlus } from '../frontend/plugins/energyplusRunner.js'
import { buildTower, type TowerOptions } from './example_student_tower_plan.mts'

const [epwPath, outPath, levelArg, optsArg, epArg] = (process.env.TOWER_ARGS ?? '').split('|')
const level = (levelArg || 'systems') as Level
const opts: TowerOptions = optsArg ? JSON.parse(optsArg) : {}
const heatC = opts.bedHeatC ?? 21
const r0 = (n: number) => Math.round(n)
const r1 = (n: number) => +n.toFixed(1)

const plan = buildTower(opts)
const built = buildDocument(plan)
if (!built.ok) throw new Error(JSON.stringify(built.issues.slice(0, 10)))
const full = built.doc as any
// Scenario only (not a plan input: the plan takes MVHR recovery from the system template, a finding): recovery override.
const rec = (opts as any).mvhrRecovery
if (rec != null) for (const z of full.zones) for (const v of z.ventilation) if (v.kind === 'mvhr') v.recovery_sensible_pct = rec
const doc = levelDocument(ModelDocument.parse(full), level, level === 'fabric' ? heatC : null) as any
const weather = await weatherFromBytes(new Uint8Array(readFileSync(epwPath!)), path.basename(epwPath!), 'local')

let t = performance.now()
const inst = instantEstimate(doc, { weather })
const instMs = performance.now() - t
t = performance.now()
const run = simulate(full, { weather, options: runOptionsFor(doc), level, fabric_heat_c: level === 'fabric' ? heatC : null, hourly: true } as any)
const runMs = performance.now() - t
if (!run.ok) throw new Error('run: ' + JSON.stringify(run.missing).slice(0, 2000))
const s = run.summary
const res = run.results as any

// Hourly operative and air temperatures per zone, averaged to hours (the run is in quarter hours).
const hourly = (a: ArrayLike<number> | undefined) => {
  if (!a) return null
  const k = a.length / 8760
  const out = new Array(8760)
  for (let h = 0; h < 8760; h++) { let x = 0; for (let j = 0; j < k; j++) x += a[h * k + j]!; out[h] = +(x / k).toFixed(2) }
  return out
}
const zoneTemps = res.zones.map((z: any, i: number) => ({ id: doc.zones[i].id, name: s.zones[i]?.name, op: hourly(z.hourly?.theta_operative_c), air: hourly(z.hourly?.theta_air_c) }))

let ep: any = null
if (epArg === 'ep') {
  const prep = energyPlusInput(full, run.results, { weather, level, fabric_heat_c: level === 'fabric' ? heatC : null } as any)
  if (!prep.ok) ep = { error: prep.missing }
  else {
    t = performance.now()
    const out = await runEnergyPlus({ ...prep.input, epw: readFileSync(epwPath!, 'utf8') }, path.join(os.tmpdir(), 'tower-ep', path.basename(outPath!, '.json')))
    const wall = (performance.now() - t) / 1000
    const e = energyPlusSummary(prep.doc, run.results, prep.input, out, weather, level)
    ep = {
      wall_s: r1(wall), severe: e.severe, warnings: e.warnings, severe_text: e.severe_text,
      heating_kwh: r0(e.building.heating_kwh), cooling_kwh: r0(e.building.cooling_kwh), peak_heating_kw: r1(e.building.peak_heating_w / 1000),
      monthly_heating_kwh: e.building.monthly.heating_kwh.map(r0), notes: e.notes,
      eui: e.energy && (e.energy as any).ok ? r1((e.energy as any).eui_kwh_per_m2) : null,
      zones: e.zones.map((z: any, i: number) => ({ name: s.zones[i]?.name, heating_kwh: r0(z.heating_kwh), cooling_kwh: r0(z.cooling_kwh), op: hourly(z.hourly?.theta_operative_c ?? z.operative_c) })),
      raw_zone_keys: Object.keys(e.zones[0] ?? {}),
    }
  }
}

const conds = res.zones.map((z: any) => z.conductances)
const junction: Record<string, number> = {}
for (const c of conds) for (const j of c?.bridging?.junctions ?? []) junction[j.type] = (junction[j.type] ?? 0) + j.h_w_per_k
const conductance = { bridging_w_per_k: r1(conds.reduce((t: number, c: any) => t + (c?.bridging?.total_w_per_k ?? 0), 0)), junctions: Object.fromEntries(Object.entries(junction).map(([k, v]) => [k, r1(v)])), keys: Object.keys(conds[0] ?? {}) }
const result = {
  conductance,
  options: opts, level, weather: s.weather, floor_m2: r1(s.building.floor_m2), zones: doc.zones.length, totals: built.totals, notes: built.notes,
  instant: inst.ok ? { ms: r0(instMs), heating_kwh: r0(inst.estimate.building.heating_kwh), cooling_kwh: r0(inst.estimate.building.cooling_kwh), notes: inst.estimate.notes } : { missing: inst.missing },
  run: {
    ms: r0(runMs), heating_kwh: r0(s.building.heating_kwh), cooling_kwh: r0(s.building.cooling_kwh),
    peak_heating_kw: r1(s.building.peak_heating_w / 1000), peak_cooling_kw: r1(s.building.peak_cooling_w / 1000),
    monthly_heating_kwh: s.building.monthly.heating_kwh.map(r0), monthly_cooling_kwh: s.building.monthly.cooling_kwh.map(r0),
    breakdown: s.breakdown.map((b) => ({ term: b.term, kwh: r0(b.kwh) })),
    by_surface: s.by_surface.map((b) => ({ kind: b.kind, term: b.term, kwh: r0(b.kwh) })),
    window_solar: s.window_solar.map((w) => ({ facing: w.facing, transmitted_kwh: r0(w.transmitted_kwh), absorbed_kwh: r0(w.absorbed_kwh) })),
    energy: s.energy && (s.energy as any).ok ? {
      eui: r1((s.energy as any).eui_kwh_per_m2), total_kwh: r0((s.energy as any).total_kwh),
      end_uses: (s.energy as any).end_uses.map((x: any) => ({ end_use: x.end_use, fuel: x.fuel, kwh: r0(x.kwh) })),
      systems: (s.energy as any).systems.map((x: any) => ({ label: x.label, served_kwh: r0(x.served_kwh), fuel_kwh: r0(x.fuel_kwh), eff: x.efficiency })),
      pumps: (s.energy as any).pumps.map((p: any) => ({ label: p.label, kwh: r0(p.kwh) })),
      other: (s.energy as any).other_loads.map((p: any) => ({ label: p.label ?? p.name, kwh: r0(p.kwh) })),
      not_modelled: (s.energy as any).not_modelled, no_hot_water: (s.energy as any).no_hot_water,
    } : s.energy,
    design: s.design_heat_loss && (s.design_heat_loss as any).ok !== false ? s.design_heat_loss : s.design_heat_loss,
    zones: s.zones.map((z) => ({ name: z.name, floor_m2: r1(z.floor_m2), heating_kwh: r0(z.heating_kwh), cooling_kwh: r0(z.cooling_kwh), hours: z.hours, air: z.air, breakdown: z.breakdown.map((b) => ({ term: b.term, kwh: r0(b.kwh) })) })),
  },
  outdoor: hourly(res.weather?.theta_e_c ?? res.hourly?.theta_e_c),
  zone_temps: zoneTemps,
  energyplus: ep,
}
writeFileSync(outPath!, JSON.stringify(result) + '\n')
console.log(JSON.stringify({ level, zones: result.zones, floor: result.floor_m2, instant: [result.instant.heating_kwh, result.instant.cooling_kwh, (result.instant as any).ms + 'ms'], run: [result.run.heating_kwh, result.run.cooling_kwh, result.run.peak_heating_kw + 'kW', result.run.ms + 'ms'], ep: ep && [ep.heating_kwh, ep.cooling_kwh, ep.peak_heating_kw, ep.wall_s + 's', 'severe ' + ep.severe] }))
