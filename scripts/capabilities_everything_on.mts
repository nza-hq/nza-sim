/**
 * Integration of Briefs 130–139: the extended school with every new capability switched on at once, through the app's
 * own path (buildDocument → simulate with runOptionsFor) and through EnergyPlus (the translator), against the school as
 * drawn. An EXAMPLE: the inputs below are stated for this run only, not facts about the building.
 *
 *  130 curves       VRF cooling (y4): a chiller curve, ILLUSTRATIVE table (EER 5.0/4.4/3.8/3.2 at 20/25/30/35 °C, 28 kW,
 *                   air-to-air); VRF heating (y3): an ILLUSTRATIVE air-to-air table (COP 2.4–4.2, 22–30 kW, A−7 to A12, at a
 *                   20 °C indoor rating temperature). The school has no wet heat pump; the boilers keep their efficiency.
 *  132 losses       boiler 1 (y1): 60 m of flow and return in the original corridor (z10), 0.25 W/m·K, 70 °C mean, hot
 *                   October to April; hot water y7: a store declared 2.5 kWh in 24 h (BS EN 12897) in the store (z12).
 *  133 ground       ISO 13370, clay or silt (the plan's ground_soil).
 *  134 fans         both MVHRs (y5 hall, y6 ICT/classroom 6) on CO₂ demand (1000 / 400 ppm, 0.0052 l/s a person), min
 *                   30 %, fans 300 Pa at 0.6 each, fan laws with 25 % static pressure (as the Brief 134 example).
 *  135 moisture     ICT suite (z14) and classroom 6 (z16): people seated, very light work (ASHRAE); cooling coil leaving
 *                   air 13 °C; dehumidify above 60 % RH; humidify below 30 % RH.
 *  136 overshading  a neighbouring block 15 m south of the original wing, 64 m × 10 m, 12 m tall.
 *  137 daylight     continuous dimming (as the Brief 137 example's geometry rule) on the lighting systems whose rooms all
 *                   take it; the rest listed.
 *  138 doors        classrooms 1–3 (z3–z5) to the corridor (z10): doors 0.9 × 2.1 m, Cd 0.6, open half of the school
 *                   ventilation hours.
 *  131 accounts     carbon from today's tool's factors (carbonFromToday), an ILLUSTRATIVE tariff (24.5 p/kWh + 60 p/day
 *                   electricity, 6.2 p/kWh + 31 p/day gas, export 15 p/kWh), PV 20 kWp south at 30° (PVWatts defaults).
 *  139 weather      the file as it is (no morphing: no change factors ship; stated).
 *
 * Run from frontend/:  npx vite-node ../scripts/capabilities_everything_on.mts <weather.epw> <out.json> [<EnergyPlus runs dir>]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { carbonFromToday, pvDefaults } from '../frontend/src/sim2/geometry/energy'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { runOptionsFor, simulate } from '../frontend/src/sim2/run/seam'
import { energyPlusInput, energyPlusSummary } from '../frontend/src/sim2/run/energyplus'
import { ModelDocument } from '../frontend/src/thermal/schema/model'
// @ts-expect-error plain JS module
import { runEnergyPlus } from '../frontend/plugins/energyplusRunner.js'

const root = path.resolve(__dirname, '..')
const [epwPath, outPath, runsArg] = process.argv.slice(2)
const runs = runsArg ?? path.join(os.tmpdir(), 'nza-capabilities-all')
const weather = await weatherFromBytes(new Uint8Array(readFileSync(epwPath)), path.basename(epwPath), 'local')
const plan0 = upgradePlan(JSON.parse(readFileSync(path.join(root, 'docs/examples/extended_school.plan.json'), 'utf8')).plan)

// ── Plan-level inputs (ground, fans) ─────────────────────────────────────────────────────────────────────────────
const plan: any = structuredClone(plan0)
plan.building = { ...plan.building, ground_soil: 'clay_silt' }
const VAV = { pressure_pa: 300, total_efficiency: 0.6, extract_pressure_pa: 300, extract_total_efficiency: 0.6, part_load: 'affinity', static_fraction: 0.25 }
for (const id of ['y5', 'y6']) Object.assign(plan.systems.find((x: any) => x.id === id), { runs: 'demand', demand_min: 0.3, fan: VAV, demand_co2: { setpoint_ppm: 1000, outdoor_ppm: 400, l_s_per_person: 0.0052 } })
const built = buildDocument(plan)
if (!built.ok) throw new Error(JSON.stringify(built.issues))
const d: any = structuredClone(built.doc)
const zid = (name: string) => d.zones.find((z: any) => z.id === name)!.id

// ── 130 curves ───────────────────────────────────────────────────────────────────────────────────────────────────
const y4 = d.system_groups.find((g: any) => g.id === 'cooling_y4')
y4.capacity_kw = null  // the chiller curve's points state its output
y4.performance = { kind: 'chiller', points: [[20, 5.0], [25, 4.4], [30, 3.8], [35, 3.2]].map(([t, e]) => ({ outdoor_c: t, eer: e, capacity_kw: 28 })), delivers_to: 'air', min_modulation_ratio: 0.25, cd: null }
const y3 = d.system_groups.find((g: any) => g.id === 'heating_y3')
y3.source = 'ambient_air'; y3.design_flow_c = 20
// ILLUSTRATIVE air-to-air table at one indoor rating temperature, 20 °C (the library curves are for water; refused).
const HP_PTS: [number, number, number, number][] = [[-7, 20, 22, 2.4], [2, 20, 25, 3.0], [7, 20, 28, 3.6], [12, 20, 30, 4.2]]
y3.capacity_kw = null
y3.performance = { kind: 'heat_pump', points: HP_PTS.map(([sc, fc, kw, cop]) => ({ source_c: sc, flow_c: fc, cop, capacity_kw: kw })), library: null, flow_curve: null, source_c: null, delivers_to: 'air', min_modulation_ratio: 0.25, cd: null }
// ── 132 losses ───────────────────────────────────────────────────────────────────────────────────────────────────
d.system_groups.find((g: any) => g.id === 'heating_y1').pipework = [{ id: 'corridor_fr', label: 'Corridor flow and return', location: { kind: 'zone', zone_id: zid('z10') }, length: { m: 60 }, water_c: 70, loss: { w_per_m_k: 0.25 }, runs: 'continuous', season_months: [1, 2, 3, 4, 10, 11, 12], default_from: 'stated for this example' }]
d.system_groups.find((g: any) => g.id === 'dhw_y7').store_loss = { loss: { declared_kwh_per_24h: 2.5 }, location: { kind: 'zone', zone_id: zid('z12') }, default_from: 'stated for this example' }
// ── 135 moisture ─────────────────────────────────────────────────────────────────────────────────────────────────
for (const id of ['z14', 'z16']) d.zones.find((z: any) => z.id === id).moisture = { people_activity: 'seated_very_light_work', sources: [], capacitance_multiplier: null, dehumidify: { control: 'max_rh', max_rh_pct: 60 }, humidify: { min_rh_pct: 30 }, cooling_coil_supply_c: 13 }
// ── 136 neighbour ────────────────────────────────────────────────────────────────────────────────────────────────
d.obstructions = { self_shading: false, blocks: [{ id: 'south_block', label: 'Neighbouring block (example)', footprint: [[0, -25], [64, -25], [64, -15], [0, -15]], bottom_m: 0, top_m: 12 }], trees: [] }
// ── 138 doors ────────────────────────────────────────────────────────────────────────────────────────────────────
const sched = d.zones.find((z: any) => z.id === 'z17').ventilation.find((v: any) => v.control_schedule_ref)?.control_schedule_ref ?? 'always_on'
d.interzone_air = ['z3', 'z4', 'z5'].map((z) => ({ id: `door_${z}`, label: `Door ${z} to corridor`, kind: 'door', zone_a: zid(z), zone_b: zid('z10'), width_m: 0.9, height_m: 2.1, cd: 0.6, open_fraction: 0.5, hours_ref: sched }))
// ── 137 daylight (the Brief 137 example's rule) ──────────────────────────────────────────────────────────────────
const lit = new Set<string>(), skipped: string[] = []
for (const z of d.zones) {
  if (!z.profile_refs.lighting.length) continue
  const all = d.surfaces.filter((s: any) => s.kind === 'glazing' && s.zone_a === z.id && s.zone_b === 'outside' && s.area_m2 > 0 && Math.abs(s.tilt_deg - 90) < 1e-6)
  if (!all.length) { skipped.push(`${z.name || z.id}: no windows`); continue }
  const byAz = new Map<number, number>()
  for (const s of all) byAz.set(s.azimuth_deg, (byAz.get(s.azimuth_deg) ?? 0) + s.area_m2)
  const wallAz = [...byAz.entries()].sort((x, y) => y[1] - x[1])[0][0]
  const glass = all.filter((s: any) => s.azimuth_deg === wallAz)
  const per = z.area_m2 / z.storeys, depth = Math.sqrt(per), width = per / depth
  const a = glass.reduce((t: number, s: any) => t + s.area_m2 * (1 - (s.frame_fraction ?? 0)), 0) / z.storeys
  const head = 0.9 + a / width
  if (head > z.height_m - 0.1) { skipped.push(`${z.name || z.id}: glass does not fit one band below the ceiling`); continue }
  z.daylight = { window_surface_ids: glass.map((s: any) => s.id), depth_m: depth, sill_m: 0.9, head_m: Math.max(head, 0.95), working_plane_m: 0.8, obstruction_deg: 0, reflectance: { floor: 0.2, walls: 0.5, ceiling: 0.7 }, ground_reflectance: 0.2, visible_transmittance: { stated: 0.7 }, maintenance_factor: 0.9, reference_points: [{ depth_m: depth / 3, fraction: 0.5 }, { depth_m: (2 * depth) / 3, fraction: 0.5 }] }
  lit.add(z.id)
}
for (const g of d.system_groups) if (g.service === 'lighting') {
  if (!g.zones.every((id: string) => lit.has(id))) { skipped.push(`lighting system ${g.label || g.id}: serves rooms without daylight geometry, so not dimmed`); continue }
  g.daylight_control = { kind: 'continuous', setpoint: { lux: 300 }, min_power_fraction: 0.3, min_light_fraction: 0.2 }
}
for (const z of d.zones) if (z.daylight) for (const pid of z.profile_refs.lighting) { const p = d.profiles.find((x: any) => x.id === pid); if (p.relationship_to_occupancy === 'proportional_with_spill' && p.daylight_factor < 1) p.daylight_factor = 1 }
for (const z of d.zones) if (z.daylight && !d.system_groups.some((g: any) => g.daylight_control && g.zones.includes(z.id))) delete z.daylight
// ── 131 accounts ─────────────────────────────────────────────────────────────────────────────────────────────────
const today = carbonFromToday(), pv = pvDefaults()
const energy = {
  carbon: { source: today.source, kg_per_kwh: today.kg_per_kwh, export_kg_per_kwh: 0 },
  cost: { source: 'Illustrative tariff for this worked example only (not a published rate)', tariffs: { electricity: { unit_p_per_kwh: 24.5, standing_p_per_day: 60 }, gas: { unit_p_per_kwh: 6.2, standing_p_per_day: 31 } }, export_p_per_kwh: 15 },
}
d.energy = { ...energy, pv: { arrays: [{ id: 'roof', label: 'South roof (example)', dc_kwp: 20, tilt_deg: 30, azimuth_deg: 180, module_type: 'standard', mounting: 'roof_mount', system_losses_pct: pv.system_losses_pct, inverter_efficiency_pct: pv.inverter_efficiency_pct, dc_ac_ratio: pv.dc_ac_ratio, default_from: pv.default_from }] } }
const on = ModelDocument.parse(d)
// As drawn, with the same carbon and tariff (so its carbon and cost can be set beside), nothing else.
const b0 = buildDocument(plan0)
if (!b0.ok) throw new Error(JSON.stringify(b0.issues))
const drawnPlain: any = structuredClone(b0.doc)
drawnPlain.energy = energy
const asDrawn = ModelDocument.parse(drawnPlain)

const eu = (e: any, k: string) => Math.round(e.end_uses.filter((l: any) => l.end_use === k).reduce((a: number, l: any) => a + l.kwh, 0))
function summarise(doc: any, label: string) {
  const t0 = Date.now()
  const r = simulate(doc, { weather, options: runOptionsFor(doc), hourly: true })
  if (!r.ok) throw new Error(`${label}: ${JSON.stringify(r.missing)}`)
  const s = r.summary, e: any = s.energy
  if (!e?.ok) throw new Error(`${label}: ${JSON.stringify(e)}`)
  const acc = e.accounts
  // Rule 9 with everything on: carbon over end uses = over fuels; each carbon line's kWh = its end-use line's.
  let carbonCheck: any = null
  if (acc.carbon?.ok) {
    const overEndUses = acc.carbon.lines.reduce((x: number, l: any) => x + l.kg, 0), overFuels = acc.carbon.by_fuel.reduce((x: number, f: any) => x + f.kg, 0)
    const pvKg = (acc.carbon.pv_self?.kg ?? 0) + (acc.carbon.pv_export?.kg ?? 0)
    const kwhMismatch = e.end_uses.filter((l: any) => Math.abs((acc.carbon.lines.find((c: any) => c.end_use === l.end_use && c.fuel === l.fuel)?.kwh ?? 0) - l.kwh) > 1e-6 * Math.max(1, l.kwh)).map((l: any) => `${l.end_use}|${l.fuel}`)
    carbonCheck = { over_end_uses_kg: +overEndUses.toFixed(3), pv_kg: +pvKg.toFixed(3), end_uses_plus_pv_kg: +(overEndUses + pvKg).toFixed(3), over_fuels_kg: +overFuels.toFixed(3), total_kg: +acc.carbon.total_kg.toFixed(3), closes: Math.abs(overEndUses + pvKg - overFuels) < 1e-6 * Math.max(1, overFuels) && Math.abs(overFuels - acc.carbon.total_kg) < 1e-6 * Math.max(1, overFuels), end_use_lines_matching: kwhMismatch.length === 0 ? 'all' : kwhMismatch }
  }
  return {
    r, row: {
      run_s: (Date.now() - t0) / 1000,
      heating_demand_kwh: Math.round(s.building.heating_kwh), cooling_demand_kwh: Math.round(s.building.cooling_kwh),
      end_uses_kwh: Object.fromEntries(e.end_uses.map((l: any) => [`${l.end_use}|${l.fuel}`, Math.round(l.kwh)])),
      total_kwh: Math.round(e.total_kwh), eui_kwh_m2: +e.eui_kwh_per_m2.toFixed(1),
      by_fuel_kwh: Object.fromEntries(e.by_fuel.map((f: any) => [f.fuel, Math.round(f.kwh)])),
      curves: e.curves.map((c: any) => ({ id: c.id, seasonal: c.seasonal == null ? null : +c.seasonal.toFixed(2), stated: c.stated_metric, hours_running: c.hours_running, method: c.method })),
      losses: e.losses.map((l: any) => ({ label: l.label, heat_kwh: Math.round(l.heat_kwh), fuel_kwh: Math.round(l.fuel_kwh), method: l.method })),
      fans: e.fans.filter((f: any) => /y5|y6/.test(f.id)).map((f: any) => ({ id: f.id, zone: f.zone_id, kwh: Math.round(f.kwh), mean_flow_share: f.mean_flow_share == null ? null : +f.mean_flow_share.toFixed(3), method: f.method })),
      lighting_controls: e.lighting_controls.map((l: any) => ({ zone: l.zone_name, saved_kwh: Math.round(l.daylight_saving_kwh), kwh: Math.round(l.kwh) })),
      moisture: s.zones.filter((z: any) => z.moisture).map((z: any) => ({ zone: z.name, rh_mean: +z.moisture.rh_mean.toFixed(1), rh_max: +z.moisture.rh_max.toFixed(1), hours_above_70: z.moisture.hours_above_70, latent_cooling_kwh: Math.round(z.moisture.latent_cooling_kwh), humidification_kwh: Math.round(z.moisture.humidification_kwh) })),
      interzone: s.zones.flatMap((z: any) => (z.breakdown ?? []).filter?.((l: any) => l.term === 'interzone_air') ?? []).length,
      ground: (r.results as any).ground ? { method: (r.results as any).ground.label ?? 'iso13370', b_prime_m: +(r.results as any).ground.b_prime_m.toFixed(2) } : null,
      obstructions: s.obstructions ? { method: (s.obstructions as any).method ?? null } : null,
      peaks: { electricity_kw: acc.peaks.electricity ? +acc.peaks.electricity.year.kw.toFixed(1) : null, gas_kw: acc.peaks.gas ? +acc.peaks.gas.year.kw.toFixed(1) : null, grid_import_kw: acc.peaks.grid_import ? +acc.peaks.grid_import.year.kw.toFixed(1) : null },
      pv: acc.pv?.ok ? { ac_kwh: Math.round(acc.pv.ac_kwh), self_kwh: Math.round(acc.pv.self_kwh), export_kwh: Math.round(acc.pv.export_kwh), not_included: acc.pv.not_modelled } : acc.pv,
      carbon_t: acc.carbon?.ok ? +(acc.carbon.total_kg / 1000).toFixed(2) : acc.carbon,
      cost_gbp: acc.cost?.ok ? Math.round(acc.cost.total_gbp) : acc.cost,
      carbon_check: carbonCheck,
      not_modelled: e.not_modelled,
      method_notes: s.method_notes,
    },
  }
}

const out: any = { source: 'scripts/capabilities_everything_on.mts', weather: { file: weather.file_name, sha256: weather.sha256 }, skipped_daylight: skipped }
const a = summarise(asDrawn, 'as drawn'), b = summarise(on, 'everything on')
out.as_drawn = a.row; out.everything_on = b.row
console.log(JSON.stringify({ as_drawn: { ...a.row, not_modelled: undefined, method_notes: undefined }, everything_on: { ...b.row, not_modelled: undefined, method_notes: undefined } }, null, 1))
// ── EnergyPlus: the third tier on the everything-on document ─────────────────────────────────────────────────────
for (const [k, x, doc] of [['as_drawn', a, asDrawn], ['everything_on', b, on]] as const) {
  const prep = energyPlusInput(doc as any, x.r.results, { weather })
  if (!prep.ok) { out[`${k}_energyplus`] = { refused: prep.missing }; console.log(k, 'EnergyPlus refused', JSON.stringify(prep.missing)); continue }
  const dir = path.join(runs, k)
  const o = await runEnergyPlus({ ...prep.input, epw: readFileSync(epwPath, 'utf8') }, dir)
  const err = (() => { try { return readFileSync(path.join(dir, 'eplusout.err'), 'utf8') } catch { return '' } })()
  const severe = (err.match(/\*\* Severe/g) ?? []).length, fatal = (err.match(/\*\*  Fatal/g) ?? []).length
  const m = err.match(/EnergyPlus Completed Successfully-- (\d+) Warning; (\d+) Severe Errors/)
  const ep = energyPlusSummary(prep.doc, x.r.results, prep.input, o, weather, 'systems') as any
  out[`${k}_energyplus`] = {
    heating_demand_kwh: Math.round(ep.building.heating_kwh), cooling_demand_kwh: Math.round(ep.building.cooling_kwh),
    total_kwh: ep.energy?.ok ? Math.round(ep.energy.total_kwh) : null, eui_kwh_m2: ep.energy?.ok ? +ep.energy.eui_kwh_per_m2.toFixed(1) : null,
    severe_errors: m ? Number(m[2]) : severe, fatal, warnings: m ? Number(m[1]) : null, completed: !!m, notes: prep.input.notes ?? prep.notes ?? null,
  }
  console.log(k, 'EnergyPlus', JSON.stringify({ ...out[`${k}_energyplus`], notes: undefined }))
}
writeFileSync(outPath, JSON.stringify(out, null, 1) + '\n')
