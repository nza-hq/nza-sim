/**
 * Brief 137: the effect of daylight dimming on a worked example (docs/examples/*.plan.json), through the workspace's
 * hourly run (simulate with runOptionsFor), once as built and once with a continuous dimming control (to the space's
 * lux where it states one, else 500 lux; min power 0.3, min light 0.2) on every lighting system.
 *
 * The plans do not hold the daylight geometry, so this script states it for each zone whose outside glazing all faces
 * one way (the facade with the most glass; glass on other facades is not counted), and says so in its output (an example, not a result for the building): the room square (depth = √floor area
 * per storey), sill 0.9 m, head just high enough for the glass to fit the room's width (at most the storey height less
 * 0.1 m), working plane 0.8 m, no obstruction, reflectances floor 0.2 / walls 0.5 / ceiling 0.7, ground 0.2, VT stated
 * 0.7, maintenance factor 0.9, two reference points at a third and two thirds of the depth controlling half each.
 * Zones with glass on several facades, or none, are left without daylight dimming, listed.
 *
 * Run from frontend/:  npx vite-node ../scripts/137_daylight_example.mts <plan.json> <weather.epw> <out.json>
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { runOptionsFor, simulate } from '../frontend/src/sim2/run/seam'
import { ModelDocument } from '../frontend/src/thermal/schema/model'

const [planPath, epwPath, outPath] = process.argv.slice(2)
const built = buildDocument(upgradePlan(JSON.parse(readFileSync(planPath!, 'utf8')).plan))
if (!built.ok) throw new Error(JSON.stringify(built.issues))
const doc = built.doc as any
const weather = await weatherFromBytes(new Uint8Array(readFileSync(epwPath!)), path.basename(epwPath!), 'local')

const run = (d: any) => {
  const r = simulate(d, { weather, options: runOptionsFor(d) })
  if (!r.ok) throw new Error(JSON.stringify(r.missing))
  const s = r.summary
  if (!s.energy?.ok) throw new Error(JSON.stringify(s.energy))
  const eu = (k: string) => s.energy!.ok ? s.energy!.end_uses.filter((l: any) => l.end_use === k).reduce((a: number, l: any) => a + l.kwh, 0) : NaN
  return { heating_kwh: Math.round(s.building.heating_kwh), cooling_kwh: Math.round(s.building.cooling_kwh), lighting_kwh: Math.round(eu('lighting')), heating_fuel_kwh: Math.round(eu('heating')), cooling_fuel_kwh: Math.round(eu('cooling')), eui: +s.energy!.eui_kwh_per_m2.toFixed(1), lighting_controls: s.energy!.ok ? s.energy!.lighting_controls.map((l: any) => ({ zone: l.zone_name, label: l.label, without_kwh: Math.round(l.undimmed_kwh), saved_kwh: Math.round(l.daylight_saving_kwh), kwh: Math.round(l.kwh) })) : [] }
}

const before = run(doc)
const d: any = structuredClone(doc)
const lit = new Set<string>(), skipped: string[] = []
for (const z of d.zones) {
  if (!z.profile_refs.lighting.length) continue
  const all = d.surfaces.filter((s: any) => s.kind === 'glazing' && s.zone_a === z.id && s.zone_b === 'outside' && s.area_m2 > 0 && Math.abs(s.tilt_deg - 90) < 1e-6)
  if (!all.length) { skipped.push(`${z.name || z.id}: no windows`); continue }
  // The window wall: the facade with the most glass. Glass on other facades is not counted (the run lists it).
  const byAz = new Map<number, number>()
  for (const s of all) byAz.set(s.azimuth_deg, (byAz.get(s.azimuth_deg) ?? 0) + s.area_m2)
  const wallAz = [...byAz.entries()].sort((x, y) => y[1] - x[1])[0][0]
  const glass = all.filter((s: any) => s.azimuth_deg === wallAz)
  const per = z.area_m2 / z.storeys, depth = Math.sqrt(per), width = per / depth
  const a = glass.reduce((t: number, s: any) => t + s.area_m2 * (1 - (s.frame_fraction ?? 0)), 0) / z.storeys
  const head = 0.9 + a / width
  if (head > z.height_m - 0.1) { skipped.push(`${z.name || z.id}: glass does not fit one band below the ceiling`); continue }
  z.daylight = {
    window_surface_ids: glass.map((s: any) => s.id), depth_m: depth, sill_m: 0.9, head_m: Math.max(head, 0.95), working_plane_m: 0.8, obstruction_deg: 0,
    reflectance: { floor: 0.2, walls: 0.5, ceiling: 0.7 }, ground_reflectance: 0.2, visible_transmittance: { stated: 0.7 }, maintenance_factor: 0.9,
    reference_points: [{ depth_m: depth / 3, fraction: 0.5 }, { depth_m: (2 * depth) / 3, fraction: 0.5 }],
  }
  lit.add(z.id)
}
for (const g of d.system_groups) if (g.service === 'lighting') {
  if (!g.zones.every((zid: string) => lit.has(zid))) { skipped.push(`lighting system ${g.label || g.id}: serves rooms without daylight geometry, so not dimmed`); continue }
  const spaceLux = g.zones.every((zid: string) => { const z = d.zones.find((x: any) => x.id === zid); return z.profile_refs.lighting.every((pid: string) => d.profiles.find((p: any) => p.id === pid)?.lux != null) })
  g.daylight_control = { kind: 'continuous', setpoint: spaceLux ? 'space_lux' : { lux: 500 }, min_power_fraction: 0.3, min_light_fraction: 0.2 }
}
// The plans' legacy fixed daylight cut (daylight_factor on 'proportional_with_spill', 09:00–17:00) would count daylight
// twice with dimming: the run refuses it, so the dimmed case sets it to 1 on the dimmed rooms' profiles (stated).
const legacy: string[] = []
for (const z of d.zones) if (z.daylight) for (const pid of z.profile_refs.lighting) { const p = d.profiles.find((x: any) => x.id === pid); if (p.relationship_to_occupancy === 'proportional_with_spill' && p.daylight_factor < 1) { legacy.push(`${p.label || p.id}: ${p.daylight_factor} → 1`); p.daylight_factor = 1 } }
for (const z of d.zones) if (z.daylight && !d.system_groups.some((g: any) => g.daylight_control && g.zones.includes(z.id))) delete z.daylight
const after = run(ModelDocument.parse(d))
const notCounted = (() => { const r = simulate(ModelDocument.parse(d), { weather, options: runOptionsFor(d) }); return r.ok && r.summary.energy?.ok ? r.summary.energy.not_modelled.filter((n: string) => /daylight/.test(n)) : [] })()
const out = { source: 'scripts/137_daylight_example.mts', plan: path.basename(planPath!), weather: path.basename(epwPath!), assumptions: 'see the script header: example daylight geometry, not the building\'s', dimmed_zones: d.zones.filter((z: any) => z.daylight).map((z: any) => z.name || z.id), skipped, legacy_daylight_factor_set_to_1: legacy, not_counted: notCounted, before, after }
writeFileSync(outPath!, JSON.stringify(out, null, 1) + '\n')
console.log(JSON.stringify({ before: { ...before, lighting_controls: undefined }, after: { ...after, lighting_controls: after.lighting_controls.length }, skipped: skipped.length }, null, 1))
