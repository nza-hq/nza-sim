/**
 * Overnight test (3 Dec 2026, Linzie 22:15): a school through NZA Sim in the order NZA works — fabric first, a setpoint
 * check, demand before systems, then gains and windows — and BB101 (2018) overheating per classroom, from the hourly run
 * and from EnergyPlus given the same building. Scenarios are plan edits a user could make in the workspace.
 *
 * Run from frontend/:
 *   npx vite-node ../scripts/overheating_school.mts <plan.json> <weather.epw> <out.json> [scenario,…] [--ep]
 * Never commit the EPW.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { type Plan, floorsOf, onFloor, upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { runOptionsFor, simulate } from '../frontend/src/sim2/run/seam'
import { energyPlusInput, energyPlusSummary } from '../frontend/src/sim2/run/energyplus'
import { zoneGains } from '../frontend/src/thermal/engine/gains'
import { assessAdaptive, type ComfortCategory } from '../frontend/src/thermal/engine/comfort'
// @ts-expect-error plain JS module
import { runEnergyPlus } from '../frontend/plugins/energyplusRunner.js'

const args = process.argv.slice(2)
const withEp = args.includes('--ep')
const [planPath, epwPath, outPath, list] = args.filter((a) => !a.startsWith('--'))
const file = JSON.parse(readFileSync(planPath!, 'utf8'))
const base: Plan = upgradePlan(file.plan)
const weather = await weatherFromBytes(new Uint8Array(readFileSync(epwPath!)), path.basename(epwPath!), 'local')
const te = weather.weather.hours.dry_bulb
const r0 = (n: number) => Math.round(n), r1 = (n: number) => +n.toFixed(1), r2 = (n: number) => +n.toFixed(2)

/** Every floor's rooms edited by f (plan edits go through onFloor, as the workspace does). */
const eachFloor = (p: Plan, f: (q: Plan) => Plan) => { const n = floorsOf(p).length; for (let i = 0; i < n; i++) p = f(onFloor(p, i)); return onFloor(p, 0) }
const editSpaces = (p: Plan, pred: (s: Plan['spaces'][number]) => boolean, q: Partial<Plan['spaces'][number]>): Plan => ({ ...p, spaces: p.spaces.map((s) => (pred(s) ? { ...s, ...q } : s)) })
const isClass = (s: Plan['spaces'][number]) => /classroom/i.test(s.name)
const isWindowed = (s: Plan['spaces'][number]) => s.windows != null

const MOD = { full_open_below_dk: 5, min_open_above_dk: 15, min_fraction: 0.1 }
type Scenario = { key: string; what: string; level?: 'fabric' | 'spaces' | 'systems'; heatC?: number; plan?: (p: Plan) => Plan; category?: ComfortCategory }
const SCENARIOS: Scenario[] = [
  { key: 'fabric20', what: 'Fabric only: every room held at 20 °C all year, no gains, no windows, no systems', level: 'fabric', heatC: 20 },
  { key: 'spaces', what: '+ Spaces: people, equipment and the heating profile; windows shut (they arrive with Systems)', level: 'spaces' },
  { key: 'base', what: 'As designed: windows open by hand above 22 °C in teaching hours', level: 'systems' },
  { key: 'shut', what: 'Windows never opened (trickle vents and leakage only)', plan: (p) => editSpaces(p, isWindowed, { windows: { rule: 'timetable', open_above_c: null, open_fraction: 0, hours: null, controller: 'manual' } }) },
  { key: 'open24', what: 'Windows may open at any hour above 22 °C (night cooling, security permitting)', plan: (p) => editSpaces(p, isWindowed, { windows: { rule: 'temperature', open_above_c: 22, open_fraction: 1, hours: null, controller: 'manual' } }) },
  { key: 'shade', what: 'As designed + 0.8 m external shading round every window', plan: (p) => eachFloor(p, (q) => ({ ...q, windows: q.windows.map((w) => (w.door ? w : { ...w, shading_m: 0.8 })) })) },
  { key: 'ceiling', what: 'As designed but suspended ceilings in classrooms (slab mass hidden)', plan: (p) => editSpaces(p, isClass, { ceiling: 'suspended' as never }) },
  { key: 'shade_cat3', what: 'Shaded, assessed as a refurbishment (Category III)', category: 'III', plan: (p) => eachFloor(p, (q) => ({ ...q, windows: q.windows.map((w) => (w.door ? w : { ...w, shading_m: 0.8 })) })) },
  { key: 'base_cat3', what: 'As designed, assessed as a refurbishment (Category III)', category: 'III' },
  { key: 'less_cold', what: 'As designed, windows open less when cold (fully below 5 K inside − outside, 10 % above 15 K)', plan: (p) => editSpaces(p, isWindowed, { windows: { ...p.spaces.find(isWindowed)!.windows!, modulation: MOD } }) },
  { key: 'less_cold_open24', what: 'Open less when cold, and may open at any hour (night cooling)', plan: (p) => editSpaces(p, isWindowed, { windows: { rule: 'temperature', open_above_c: 22, open_fraction: 1, hours: null, controller: 'manual', modulation: MOD } }) },
  { key: 'lockout12', what: 'As designed, but windows stay shut while it is below 12 °C outside (heating-season lock-out)', plan: (p) => editSpaces(p, isWindowed, { windows: { ...p.spaces.find(isWindowed)!.windows!, open_min_outdoor_c: 12 } }) },
  { key: 'lockout12_less_cold', what: 'Lock-out below 12 °C + open less when cold', plan: (p) => editSpaces(p, isWindowed, { windows: { ...p.spaces.find(isWindowed)!.windows!, open_min_outdoor_c: 12, modulation: MOD } }) },
  { key: 'lockout12_open24', what: 'Lock-out below 12 °C, may open at any hour (night cooling)', plan: (p) => editSpaces(p, isWindowed, { windows: { rule: 'temperature', open_above_c: 22, open_fraction: 1, hours: null, controller: 'manual', open_min_outdoor_c: 12 } }) },
  { key: 'less_cold_shade', what: 'Open less when cold + 0.8 m shading round every window', plan: (p) => eachFloor(editSpaces(p, isWindowed, { windows: { ...p.spaces.find(isWindowed)!.windows!, modulation: MOD } }), (q) => ({ ...q, windows: q.windows.map((w) => (w.door ? w : { ...w, shading_m: 0.8 })) })) },
]

const want = list ? new Set(list.split(',')) : null
const out: Record<string, unknown>[] = []
for (const sc of SCENARIOS) {
  if (want && !want.has(sc.key)) continue
  const plan = sc.plan ? sc.plan(base) : base
  const built = buildDocument(plan)
  if (!built.ok) { out.push({ key: sc.key, error: built.issues }); console.log(sc.key, 'BUILD', JSON.stringify(built.issues).slice(0, 300)); continue }
  const doc = built.doc as any
  const level = sc.level ?? 'systems'
  let t = performance.now()
  const run = simulate(doc, { weather, options: runOptionsFor(doc), level, fabric_heat_c: sc.heatC ?? null })
  const ms = performance.now() - t
  if (!run.ok) { out.push({ key: sc.key, error: run.missing }); console.log(sc.key, 'RUN', JSON.stringify(run.missing).slice(0, 300)); continue }
  const s = run.summary
  // Occupancy weights per zone: the people's presence profile the run used (0..1 each hour), so occupied = present.
  const gains = zoneGains(doc, weather.weather.hours)
  const category = sc.category ?? 'II'
  const assess = (op: ArrayLike<number>, i: number) => {
    const pres = gains[i]?.occupancy?.presence
    if (!pres) return null
    const occ = Float64Array.from(pres, (x) => (x > 0 ? 1 : 0))
    return assessAdaptive({ operative_c: op, outdoor_c: te, occupied: occ, category, method: 'bb101' })
  }
  const zones = run.results.zones.map((z, i) => {
    const name = doc.zones[i].name as string
    const a = /classroom/i.test(name) ? assess(z.hourly.theta_operative_c, i) : null
    let tmin = Infinity, tmax = -Infinity
    for (const x of z.hourly.theta_air_c) { if (x < tmin) tmin = x; if (x > tmax) tmax = x }
    return {
      name, floor_m2: r1(doc.zones[i].area_m2), heating_kwh: r0(z.annual.heating_kwh), min_air_c: r2(tmin), max_air_c: r2(tmax),
      windows_open_h: s.zones[i]?.air?.hours_windows_open ?? null,
      bb101: a && { he: r1(a.criterion1.hours), we_max: r1(a.criterion2.worst_day_we), dt_max: a.criterion3.max_delta_k, failed: a.failed_count, pass: a.pass, top_max: r1(a.max_operative_c), occ_h: a.occupied_hours },
      _op: z.hourly.theta_operative_c,
    }
  })
  let ep: any = null
  if (withEp && level === 'systems') {
    const prep = energyPlusInput(doc, run.results, { weather })
    if (!prep.ok) ep = { error: prep.missing }
    else {
      t = performance.now()
      const o = await runEnergyPlus({ ...prep.input, epw: readFileSync(epwPath!, 'utf8') }, path.join(os.tmpdir(), 'nza-oh', sc.key))
      const e = energyPlusSummary(prep.doc, run.results, prep.input, o, weather, 'systems')
      ep = {
        s: r1((performance.now() - t) / 1000), severe: e.severe, heating_kwh: r0(e.building.heating_kwh),
        zones: e.zones.map((z, i) => {
          const name = doc.zones[i].name as string
          const r = (o as any).zones[(prep as any).input.zones[i].ep_name.toUpperCase()] ?? {}
          const a = /classroom/i.test(name) && r.operative_c ? assess(r.operative_c, i) : null
          return { name, heating_kwh: r0(z.heating_kwh), bb101: a && { he: r1(a.criterion1.hours), we_max: r1(a.criterion2.worst_day_we), dt_max: a.criterion3.max_delta_k, failed: a.failed_count, pass: a.pass, top_max: r1(a.max_operative_c) } }
        }),
      }
    }
  }
  const cls = zones.filter((z) => z.bb101)
  const rec = {
    key: sc.key, what: sc.what, level, category, run_s: r1(ms / 1000),
    heating_kwh: r0(s.building.heating_kwh), heating_kwh_m2: r1(s.building.heating_kwh / s.building.floor_m2), peak_heating_kw: r1(s.building.peak_heating_w / 1000),
    breakdown: s.breakdown.map((b) => ({ term: b.term, kwh: r0(b.kwh) })),
    classrooms: cls.length, classrooms_failing: cls.filter((z) => !z.bb101!.pass).length,
    zones: zones.map(({ _op, ...z }) => z), ep,
  }
  out.push(rec)
  console.log(JSON.stringify({ key: sc.key, s: rec.run_s, heat: rec.heating_kwh, fail: `${rec.classrooms_failing}/${rec.classrooms}`, ep: ep && !ep.error ? { heat: ep.heating_kwh, fail: ep.zones.filter((z: any) => z.bb101 && !z.bb101.pass).length } : ep?.error }))
}
writeFileSync(outPath!, JSON.stringify({ plan: path.basename(planPath!), weather: { file: path.basename(epwPath!), sha256: weather.sha256 }, scenarios: out }, null, 1) + '\n')
