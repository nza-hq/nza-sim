/**
 * Overnight stress test (3 Dec 2026): one stage of the extended office through the three tiers, the same calls the
 * workspace makes (instant monthly estimate, the 15-minute run, Run in EnergyPlus), at a results level (fabric, spaces,
 * systems) with optional changes a user could make (named below). Writes one JSON per stage for the findings report.
 *
 * Run from frontend/:
 *   npx vite-node ../scripts/office_stage.mts <plan.json> <weather.epw> <out.json> <level> [heat °C] [mutations,comma] [ep|noep]
 * Plan mutations (before the document is built): air_today, air_weather, q50=<n>, tb=<n>, trickle=<mm²>.
 * Document mutations (after the level is applied): cool=<°C> (every heated zone also cooled), no_windows (opening
 * windows removed), free (no heating or cooling anywhere: free running), heat_always=<°C>, no_gains.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { upgradePlan, type Plan } from '../frontend/src/sim2/geometry/plan'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { RUN_OPTIONS, instantEstimate, levelDocument, runOptionsFor, simulate, type Level } from '../frontend/src/sim2/run/seam'
import { energyPlusInput, energyPlusSummary } from '../frontend/src/sim2/run/energyplus'
import { ModelDocument } from '../frontend/src/thermal/schema/model'
import { calendar } from '../frontend/src/thermal/engine/gains'
// @ts-expect-error plain JS module
import { runEnergyPlus } from '../frontend/plugins/energyplusRunner.js'

const [planPath, epwPath, outPath, levelArg, heatArg, mutArg, epArg] = process.argv.slice(2)
const level = (levelArg ?? 'systems') as Level
const heatC = heatArg && heatArg !== '-' ? Number(heatArg) : null
const muts = (mutArg && mutArg !== '-' ? mutArg.split(',') : []).map((m) => m.split('='))
const withEp = epArg !== 'noep'
const val = (k: string) => { const m = muts.find(([a]) => a === k); return m ? (m[1] ?? '') : null }

let plan: Plan = upgradePlan(JSON.parse(readFileSync(planPath!, 'utf8')).plan)
if (val('air_today') != null) plan = { ...plan, building: { ...plan.building!, air_method: 'today' } }
if (val('air_weather') != null) plan = { ...plan, building: { ...plan.building!, air_method: 'weather_driven' } }
if (val('q50') != null) plan = { ...plan, building: { ...plan.building!, q50: Number(val('q50')) } }
if (val('tb') != null) plan = { ...plan, building: { ...plan.building!, tb_multiplier: Number(val('tb')) } }
// blinds=<W/m²>: every window type gets a light roller blind (solar transmittance 0.1, reflectance 0.5), closed above
// that sun on the window.
if (val('blinds') != null) plan = { ...plan, fabric_types: plan.fabric_types.map((f) => (f.element === 'glazing' ? { ...f, blind: { solar_transmittance: 0.1, solar_reflectance: 0.5, closes_above_w_per_m2: Number(val('blinds')) } } : f)) }
// trickle=<mm²>: every opening window type without a trickle vent gets one (winter fresh air for the free-running core).
if (val('trickle') != null) plan = { ...plan, fabric_types: plan.fabric_types.map((f) => (f.element === 'glazing' && !f.trickle ? { ...f, trickle: { area_mm2: Number(val('trickle')), cd: 0.6, flow_mode: 'single_sided' as const } } : f)) }
const built = buildDocument(plan)
if (!built.ok) throw new Error(JSON.stringify(built.issues.slice(0, 10), null, 1))
let doc = levelDocument(ModelDocument.parse(built.doc), level, level === 'fabric' ? heatC : null)
if (val('cool') != null) for (const z of doc.zones) if (z.conditioning !== 'unconditioned') z.setpoints.cool_c = Number(val('cool'))
// cool_set: every cooled room's cooling setpoint (its cooling profile dropped).
if (val('cool_set') != null) for (const z of doc.zones) if (z.setpoints.cool_c != null) Object.assign(z.setpoints, { cool_c: Number(val('cool_set')), cool_ref: null })
if (val('heat_always') != null) for (const z of doc.zones) if (z.conditioning !== 'unconditioned') Object.assign(z.setpoints, { heat_c: Number(val('heat_always')), setback_c: null, hours_ref: null, heat_ref: null })
// win_any_hour: opening windows may open at any hour (night cooling); win_open=<0..1>: how far they open.
if (val('win_any_hour') != null) for (const c of doc.controls) if (c.target.kind === 'window') (c as { hours_ref: unknown }).hours_ref = null
if (val('win_open') != null) for (const c of doc.controls) if (c.target.kind === 'window') (c as { open_fraction?: number }).open_fraction = Number(val('win_open'))
if (val('no_windows') != null) { for (const s of doc.surfaces) s.openings = s.openings.filter((o) => o.kind !== 'operable'); doc.controls = doc.controls.filter((c) => c.target.kind !== 'window') }
if (val('free') != null) for (const z of doc.zones) if (z.conditioning !== 'unconditioned') Object.assign(z.setpoints, { heat_c: null, cool_c: null, setback_c: null, hours_ref: null, heat_ref: null, cool_ref: null })
if (val('no_finishes') != null) for (const s of doc.surfaces) { (s as { inside_finish?: unknown }).inside_finish = null; (s as { inside_finish_b?: unknown }).inside_finish_b = null }
// occ_x: people per m² × the factor (a density stated as m² per person is divided); equip_x: equipment W/m² × the factor.
if (val('occ_x') != null) for (const pr of doc.profiles) if (pr.kind === 'occupancy') { const f = Number(val('occ_x')); pr.density.value = /per_person|m2_per/.test(pr.density.basis) ? pr.density.value / f : pr.density.value * f }
if (val('equip_x') != null) for (const pr of doc.profiles) if (pr.kind === 'equipment') for (const k of ['magnitude', 'active', 'baseload'] as const) { const m = (pr as Record<string, unknown>)[k] as { value: number } | null | undefined; if (m) m.value *= Number(val('equip_x')) }
if (val('no_gains') != null) for (const z of doc.zones) z.profile_refs = { occupancy: null, lighting: [], equipment: [], auxiliary: [] }
doc = ModelDocument.parse(doc)

const weather = await weatherFromBytes(new Uint8Array(readFileSync(epwPath!)), path.basename(epwPath!), 'local')
const r0 = (n: number) => Math.round(n), r1 = (n: number) => +n.toFixed(1), r2 = (n: number) => +n.toFixed(2)

let t = performance.now()
const inst = instantEstimate(doc, { weather })
const instMs = performance.now() - t
t = performance.now()
// iso_films: ISO 52016-1's fixed surface films (the referee options) at the product's quarter hours, for U·A checks.
let options = val('iso_films') != null ? { ...runOptionsFor(doc), surface_physics: RUN_OPTIONS.surface_physics, air_heat_capacity: undefined } : runOptionsFor(doc)
// out_fixed: only the outside film back to ISO's fixed (sky from the fixed 11 K too); in_fixed: only the inside film.
if (val('out_fixed') != null) options = { ...options, surface_physics: { ...options.surface_physics!, outside_convection: 'fixed', outside_longwave: undefined } }
if (val('in_fixed') != null) options = { ...options, surface_physics: { ...options.surface_physics!, inside_convection: 'by_tilt' } }
const run = simulate(doc, { weather, options, level: 'systems' })
const runMs = performance.now() - t
if (!run.ok) throw new Error('run: ' + JSON.stringify(run.missing))
const s = run.summary
const H = weather.weather.hours.count
// Occupied hours for comfort: weekdays 09:00–17:00 (the weather year's own days of the week).
// The engine's own calendar (gains.ts): 1 January a Monday.
const cal = calendar(weather.weather.hours)
const occupied = new Uint8Array(H)
for (let h = 0; h < H; h++) { const hod = cal.hourOfDay[h]!; occupied[h] = hod >= 9 && hod < 17 && cal.day[h] === 'weekday' ? 1 : 0 }
const comfort = (op: ArrayLike<number>) => {
  let over25 = 0, over28 = 0, max = -Infinity, min = Infinity, occ = 0
  for (let h = 0; h < H; h++) { max = Math.max(max, op[h]!); min = Math.min(min, op[h]!); if (!occupied[h]) continue; occ++; if (op[h]! > 25) over25++; if (op[h]! > 28) over28++ }
  return { occ_hours: occ, op_over_25_h: over25, op_over_28_h: over28, op_max_c: r1(max), op_min_c: r1(min) }
}
const result: Record<string, unknown> = {
  source: 'scripts/office_stage.mts', plan: path.basename(planPath!), level, heat_c: heatC, mutations: muts.map((m) => m.join('=')),
  weather: { file: path.basename(epwPath!), sha256: weather.sha256 },
  document: { zones: doc.zones.length, surfaces: doc.surfaces.length, systems: doc.system_groups.length, notes: built.notes },
  floor_m2: r1(s.building.floor_m2),
  instant: inst.ok
    ? { ms: r0(instMs), heating_kwh: r0(inst.estimate.building.heating_kwh), cooling_kwh: r0(inst.estimate.building.cooling_kwh), monthly_heating_kwh: inst.estimate.monthly.heating_kwh.map(r0), monthly_cooling_kwh: inst.estimate.monthly.cooling_kwh.map(r0), notes: inst.estimate.notes, breakdown: inst.estimate.breakdown.map((b) => ({ term: b.term, kwh: r0(b.kwh) })), zones: inst.estimate.zones.map((z) => ({ name: z.name, heating_kwh: r0(z.heating_kwh), cooling_kwh: r0(z.cooling_kwh) })) }
    : { missing: inst.missing },
  run: {
    ms: r0(runMs), steps_per_hour: s.steps_per_hour, heating_kwh: r0(s.building.heating_kwh), cooling_kwh: r0(s.building.cooling_kwh),
    peak_heating_kw: r1(s.building.peak_heating_w / 1000), peak_cooling_kw: r1(s.building.peak_cooling_w / 1000),
    monthly_heating_kwh: s.building.monthly.heating_kwh.map(r0), monthly_cooling_kwh: s.building.monthly.cooling_kwh.map(r0),
    breakdown: s.breakdown.map((b) => ({ term: b.term, kwh: r0(b.kwh) })), by_surface: s.by_surface.map((b) => ({ ...b, kwh: r0(b.kwh) })),
    window_solar: s.window_solar, method_notes: s.method_notes,
    energy: s.energy && (s.energy as { ok: boolean }).ok ? s.energy : (s.energy as unknown as { missing?: unknown })?.missing ?? null,
    plants: s.plants, emitters: s.emitters ?? null,
    zones: s.zones.map((z, i) => ({
      id: z.id, name: z.name, floor_m2: r1(z.floor_m2), heating_kwh: r0(z.heating_kwh), cooling_kwh: r0(z.cooling_kwh), unconditioned: z.unconditioned,
      peak_heating_w: r0(run.results.zones[i]!.annual.peak_heating_w), peak_cooling_w: r0(run.results.zones[i]!.annual.peak_cooling_w),
      hours_windows_open: z.air?.hours_windows_open ?? null, short: z.short, hours: z.hours,
      ...comfort(run.results.zones[i]!.hourly.theta_operative_c), breakdown: z.breakdown.map((b) => ({ term: b.term, kwh: r0(b.kwh) })),
    })),
  },
}
// Keep the hourly operative temperatures for the comfort analysis (rounded, one decimal).
const hourlyOut = Object.fromEntries(run.results.zones.map((z, i) => [doc.zones[i]!.name, Array.from(z.hourly.theta_operative_c, (v) => Math.round(v * 10) / 10)]))
hourlyOut['_outdoor'] = Array.from(weather.weather.hours.dry_bulb, (v) => Math.round(v * 10) / 10)
hourlyOut['_heating_kw'] = Array.from(s.hourly?.heating_w ?? run.results.zones.reduce((a, z) => { z.hourly.heating_w.forEach((v, h) => (a[h] = (a[h] ?? 0) + v)); return a }, [] as number[]), (v) => Math.round(v / 100) / 10)

if (withEp) {
  const prep = energyPlusInput(doc, run.results, { weather })
  if (!prep.ok) result.energyplus = { missing: prep.missing }
  else {
    t = performance.now()
    const out = await runEnergyPlus({ ...prep.input, epw: readFileSync(epwPath!, 'utf8') }, path.join(os.tmpdir(), 'nza-office', path.basename(outPath!, '.json')))
    const ep = energyPlusSummary(prep.doc, run.results, prep.input, out, weather, level)
    result.energyplus = {
      wall_s: r1((performance.now() - t) / 1000), warnings: ep.warnings, severe: ep.severe, severe_text: ep.severe_text,
      heating_kwh: r0(ep.building.heating_kwh), cooling_kwh: r0(ep.building.cooling_kwh), peak_heating_kw: r1(ep.building.peak_heating_w / 1000), peak_cooling_kw: r1(ep.building.peak_cooling_w / 1000),
      monthly_heating_kwh: ep.building.monthly.heating_kwh.map(r0), monthly_cooling_kwh: ep.building.monthly.cooling_kwh.map(r0),
      energy: ep.energy, notes: ep.notes,
      zones: ep.zones.map((z) => {
        const r = out.zones[prep.input.zones[ep.zones.indexOf(z)]!.ep_name.toUpperCase()] ?? {}
        return { name: z.name, heating_kwh: r0(z.heating_kwh), cooling_kwh: r0(z.cooling_kwh), peak_heating_w: r0(z.peak_heating_w), peak_cooling_w: r0(z.peak_cooling_w), ...(r.operative_c ? comfort(r.operative_c) : {}) }
      }),
    }
    for (const [k, z] of Object.entries(out.zones)) if (z.operative_c) hourlyOut[`EP:${k}`] = z.operative_c.map((v: number) => Math.round(v * 10) / 10)
  }
}
writeFileSync(outPath!, JSON.stringify(result, null, 1))
writeFileSync(outPath!.replace(/\.json$/, '.hourly.json'), JSON.stringify(hourlyOut))
const ep = result.energyplus as { heating_kwh?: number; cooling_kwh?: number } | undefined
console.log(JSON.stringify({ level, muts: result.mutations, floor: s.building.floor_m2, instant: inst.ok ? [r0(inst.estimate.building.heating_kwh), r0(inst.estimate.building.cooling_kwh)] : 'missing', run: [r0(s.building.heating_kwh), r0(s.building.cooling_kwh), r1(runMs / 1000) + 's'], ep: ep ? [ep.heating_kwh, ep.cooling_kwh] : null }))
void r2
