/**
 * Brief 136 referee (b): overshading against EnergyPlus 25.2 (docs/briefs/active/136_overshading.md, gates B1–B4).
 *
 * Small test buildings (the Brief 104 cooled room's constructions), each run open and obstructed in both engines:
 *   B1  a box, two zones stacked (20 × 10 m, 3 m storeys), windows on every side; a 12 m block 10 m to the south.
 *   B2  an L: a 20 × 10 m zone and a 6 × 10 m wing to the south at its east end, one 6 m storey; self_shading.
 *   B3  B1 plus a tree to the west (crown 2–10 m, 8 × 8 m), transmittance 0.3 May–September, 0.7 otherwise.
 * EnergyPlus gets the same obstructions through the translator (Shading:Site:Detailed / Shading:Building:Detailed,
 * PolygonClipping, its default 20-day periodic update). Per outside surface: the year's incident beam and sky diffuse
 * (EnergyPlus "Surface Outside Face Incident Beam / Sky Diffuse Solar Radiation Rate per Area"; NZA Sim the run's own
 * irradiance, obstructions.ts), and each zone's heating and cooling (the 15-minute run against EnergyPlus).
 *
 * Run from frontend/:  ENERGYPLUS_DIR=… npx vite-node ../scripts/136_referee.mts <weather.epw> <out.json> [runs dir]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ModelDocument } from '../frontend/src/thermal/schema/model'
import { parseEpw } from '../frontend/src/thermal/engine/epw'
import { runModel } from '../frontend/src/thermal/engine/model'
import { solarOnSurface } from '../frontend/src/thermal/engine/solar'
import { siteShading } from '../frontend/src/thermal/engine/obstructions'
import { toEnergyPlus } from '../frontend/src/thermal/energyplus/toEnergyPlus'
import { QUARTER_HOUR_OPTIONS } from '../frontend/src/sim2/run/seam'
// @ts-expect-error plain JS module
import { runEnergyPlus } from '../frontend/plugins/energyplusRunner.js'

const [epwPath, outPath, runsArg, only] = process.argv.slice(2)
const runs = runsArg ?? path.join(os.tmpdir(), 'nza-136')
const epwText = readFileSync(epwPath, 'utf8')
const W = await parseEpw(new Uint8Array(readFileSync(epwPath)))
const SPEC = JSON.parse(readFileSync(path.resolve(__dirname, '../validation/energyplus/104_cooled_room_spec.json'), 'utf8'))
const layers = (c: number[][]) => c.map(([d, k, cp, rho]) => (rho > 0 ? { kind: 'Material', thickness: d, conductivity: k, density: rho, specific_heat: cp } : { kind: 'Material:NoMass', thermal_resistance: d / k }))
const LIB: Record<string, any> = {
  wall: { layers: layers(SPEC.constructions.wall) }, roof: { layers: layers(SPEC.constructions.roof) },
  floor: { layers: layers(SPEC.constructions.floor) }, partition: { layers: layers(SPEC.constructions.partition) },
  window: { u_value_W_per_m2K: SPEC.window.u_w_per_m2k, g_value: SPEC.window.shgc, layers: [] },
}
// Window-to-wall ratio (B136_WWR for the diagnostic of where the window sits along its wall; 0.4 for the gates).
const WWR = Number(process.env.B136_WWR ?? 0.4)
const ia = SPEC.inside_solar_absorptance
const opaque = (id: string, zone: string, kind: string, zb: string, area: number, az: number | null, tilt: number, key: string) => ({
  id, kind, zone_a: zone, zone_b: zb, facade: null, area_m2: area, azimuth_deg: az, tilt_deg: tilt, construction_ref: { key }, g_value: null, openings: [],
  solar_absorptance: zb === 'outside' ? SPEC.solar_absorptance : null, thermal_emissivity: zb === 'outside' ? SPEC.thermal_emissivity : null, frame_fraction: null,
  inside_solar_absorptance: ia, inside_solar_absorptance_b: zb !== 'outside' && zb !== 'ground' ? ia : null, faces_up: null,
})
const glass = (id: string, zone: string, area: number, az: number) => ({
  id, kind: 'glazing', zone_a: zone, zone_b: 'outside', facade: null, area_m2: area, azimuth_deg: az, tilt_deg: 90, construction_ref: { key: 'window' }, g_value: null, openings: [],
  solar_absorptance: null, thermal_emissivity: SPEC.thermal_emissivity, frame_fraction: 0, inside_solar_absorptance: null, inside_solar_absorptance_b: null, faces_up: null,
})
type ZoneSpec = { id: string; poly: [number, number][]; floor: number; h: number; walls: { az: number; len: number }[]; top: 'roof' | string; bottom: 'ground' | string }
function document(name: string, zs: ZoneSpec[], obstructions?: unknown) {
  const surfaces: any[] = []
  const zones = zs.map((z) => {
    const own: string[] = []
    const area = Math.abs(z.poly.reduce((s, p, i) => { const q = z.poly[(i + 1) % z.poly.length]; return s + p[0] * q[1] - q[0] * p[1] }, 0) / 2)
    for (const w of z.walls) {
      const gross = w.len * z.h
      const wid = `${z.id}_w${w.az}`
      surfaces.push(opaque(wid, z.id, 'wall', 'outside', gross * (1 - WWR), w.az, 90, 'wall'), glass(`${z.id}_g${w.az}`, z.id, gross * WWR, w.az))
      own.push(wid, `${z.id}_g${w.az}`)
    }
    if (z.top === 'roof') { surfaces.push(opaque(`${z.id}_roof`, z.id, 'roof', 'outside', area, null, 0, 'roof')); own.push(`${z.id}_roof`) }
    else { surfaces.push(opaque(`${z.id}_ceil`, z.id, 'ceiling', z.top, area, null, 0, 'floor')); own.push(`${z.id}_ceil`) }
    if (z.bottom === 'ground') { surfaces.push(opaque(`${z.id}_gnd`, z.id, 'ground', 'ground', area, null, 180, 'floor')); own.push(`${z.id}_gnd`) }
    else own.push(`${z.bottom}_ceil`)
    return {
      id: z.id, name: z.id, floor: z.floor, storeys: 1, polygon: z.poly, area_m2: area, height_m: z.h, use_type: 'test', rooms: null,
      profile_refs: { occupancy: null, lighting: [], equipment: [], auxiliary: [] },
      setpoints: { heat_c: 20, cool_c: 24, setback_c: null, hours_ref: null, control_strategy: 'active_setpoint' },
      ventilation: [], infiltration_q50: null, infiltration_ach: 0.5, internal_heat_capacity_j_per_k_m2: 0, emitters: [], surfaces: own,
    }
  })
  return ModelDocument.parse({
    schema_version: '2.12',
    building: { id: name, name, decoded_building_key: null, site: { lat: W.header.latitude, lon: W.header.longitude, name: W.header.city, exposure: null, ground: { method: 'annual_mean_outdoor' }, terrain: 'city' }, orientation_deg: 0, reported_floor_area_m2: null, thermal_bridging: { mode: 'absent', multiplier: null, alpha_pct: null }, thermal_mass: { mode: null, category: null }, opening_defaults: {}, air: { method: 'today', exponent: null, single_sided_turbulence: null } },
    zones, surfaces, system_groups: [], profiles: [],
    services: { heating: { setpoint_mode: 'follow_comfort', setpoint_c: null }, cooling: { setpoint_mode: 'follow_comfort', setpoint_c: null }, dhw: { storage_setpoint_c: null, tap_outlet_temp_c: null, cold_supply_temp_c: null, load_shape: null, circulation_pump_w: null } },
    weather_ref: { kind: 'epw', station_id: null, file_name: path.basename(epwPath), file_hash: W.sha256 },
    library_refs: [], ...(obstructions ? { obstructions } : {}),
  })
}

const BOX: ZoneSpec[] = [
  { id: 'lo', poly: [[0, 0], [20, 0], [20, 10], [0, 10]], floor: 0, h: 3, walls: [{ az: 180, len: 20 }, { az: 90, len: 10 }, { az: 0, len: 20 }, { az: 270, len: 10 }], top: 'up', bottom: 'ground' },
  { id: 'up', poly: [[0, 0], [20, 0], [20, 10], [0, 10]], floor: 1, h: 3, walls: [{ az: 180, len: 20 }, { az: 90, len: 10 }, { az: 0, len: 20 }, { az: 270, len: 10 }], top: 'roof', bottom: 'lo' },
]
// The ceiling of 'lo' is the floor of 'up' (one surface, listed by both).
const L: ZoneSpec[] = [
  { id: 'main', poly: [[0, 0], [20, 0], [20, 10], [0, 10]], floor: 0, h: 6, walls: [{ az: 180, len: 14 }, { az: 90, len: 10 }, { az: 0, len: 20 }, { az: 270, len: 10 }], top: 'roof', bottom: 'ground' },
  { id: 'wing', poly: [[14, -10], [20, -10], [20, 0], [14, 0]], floor: 0, h: 6, walls: [{ az: 180, len: 6 }, { az: 90, len: 10 }, { az: 270, len: 10 }], top: 'roof', bottom: 'ground' },
]
const BLOCK = { id: 'south_block', label: 'Block 10 m south, 12 m high', footprint: [[-50, -15], [70, -15], [70, -10], [-50, -10]], bottom_m: 0, top_m: 12 }
const TREE = { id: 'tree', label: 'Tree to the west', footprint: [[-14, 1], [-6, 1], [-6, 9], [-14, 9]], bottom_m: 2, top_m: 10, transmittance_summer: 0.3, transmittance_winter: 0.7, summer_months: [5, 6, 7, 8, 9] }

function withPartition(doc: any) {
  // B2: the wall between main and wing (6 m of main's south edge), a partition.
  const d = structuredClone(doc)
  d.surfaces.push({ ...opaque('main_to_wing', 'main', 'partition', 'wing', 36, null, 90, 'partition') })
  d.zones[0].surfaces.push('main_to_wing'); d.zones[1].surfaces.push('main_to_wing')
  return ModelDocument.parse(d)
}

const CASES: { name: string; open: ModelDocument; shaded: ModelDocument }[] = [
  { name: 'B1', open: document('B1-open', BOX), shaded: document('B1', BOX, { self_shading: false, blocks: [BLOCK], trees: [] }) },
  { name: 'B2', open: withPartition(document('B2-open', L)), shaded: withPartition(document('B2', L, { self_shading: true, blocks: [], trees: [] })) },
  { name: 'B3', open: document('B3-open', BOX), shaded: document('B3', BOX, { self_shading: false, blocks: [BLOCK], trees: [TREE] }) },
]

const OPTS = { ...QUARTER_HOUR_OPTIONS, internal_gains: 'none' as const, ventilation: 'none' as const }
const SURF_VARS = ['Surface Outside Face Incident Beam Solar Radiation Rate per Area', 'Surface Outside Face Incident Sky Diffuse Solar Radiation Rate per Area', 'Surface Outside Face Thermal Radiation to Sky Heat Transfer Coefficient']

/** The year's sums per EnergyPlus surface (upper case) and variable, from eplusout_hourly.json. */
function surfaceSums(dir: string): Record<string, Record<string, number>> {
  const j = JSON.parse(readFileSync(path.join(dir, 'eplusout_hourly.json'), 'utf8'))
  const out: Record<string, Record<string, number>> = {}
  j.Cols.forEach((c: { Variable: string }, k: number) => {
    const i = c.Variable.indexOf(':')
    const key = c.Variable.slice(0, i).toUpperCase(), name = c.Variable.slice(i + 1)
    if (!SURF_VARS.includes(name)) return
    let s = 0
    for (const r of j.Rows) s += (Object.values(r)[0] as number[])[k]
    ;(out[key] ??= {})[name] = s
  })
  return out
}

/** Diagnostic: EnergyPlus's detailed sky diffuse modelling (B136_DETAILED_SKY=1), which follows a changing transmittance
 * for the sky but leaves the sky long-wave view unshaded (the translator keeps EnergyPlus's default, simple). */
const DETAILED_SKY = process.env.B136_DETAILED_SKY === '1'
async function ep(label: string, doc: ModelDocument, ours: ReturnType<typeof runModel>) {
  const input = toEnergyPlus(doc, W, LIB, ours)
  if (DETAILED_SKY && doc.obstructions?.trees.length) input.epjson.ShadowCalculation = { 'ShadowCalculation 1': { shading_calculation_method: 'PolygonClipping', shading_calculation_update_frequency_method: 'Periodic', shading_calculation_update_frequency: 20, sky_diffuse_modeling_algorithm: 'DetailedSkyDiffuseModeling' } }
  SURF_VARS.forEach((v, i) => { input.epjson['Output:Variable'][`Output:Variable s${i}`] = { key_value: '*', variable_name: v, reporting_frequency: 'Hourly' } })
  const dir = path.join(runs, label)
  const t0 = Date.now()
  const out = await runEnergyPlus({ ...input, epw: epwText }, dir)
  const shading = Object.keys(input.epjson['Shading:Site:Detailed'] ?? {}).length + Object.keys(input.epjson['Shading:Building:Detailed'] ?? {}).length
  return { out, sums: surfaceSums(dir), input, s: (Date.now() - t0) / 1000, shading }
}

const B = SURF_VARS[0], D = SURF_VARS[1], IR = SURF_VARS[2]
const report: any[] = []
for (const c of CASES.filter((x) => !only || only.split(',').includes(x.name))) {
  const t0 = performance.now(); const ro = runModel(c.open, W, LIB, OPTS); const tOpen = performance.now() - t0
  const t1 = performance.now(); const rs = runModel(c.shaded, W, LIB, OPTS); const tShaded = performance.now() - t1
  const eo = await ep(`${c.name}-open`, c.open, ro)
  const es = await ep(c.name, c.shaded, rs)
  const sh = siteShading(c.shaded, W, OPTS.solar)!
  const surfaces: any[] = []
  c.shaded.surfaces.forEach((s, i) => {
    if (s.zone_b !== 'outside' || s.tilt_deg > 90) return
    const base = solarOnSurface(W, s.azimuth_deg ?? 0, s.tilt_deg, OPTS.solar)
    const ob = sh.irradiance(i, base)
    const sum = (a: Float64Array) => a.reduce((t, x) => t + x, 0) / 1000
    const k = s.id.toUpperCase()
    const epO = eo.sums[k], epS = es.sums[k]
    if (!epO || !epS) return
    const nzaBeamF = sum(base.direct) > 0 ? sum(ob.direct) / sum(base.direct) : 1
    const epBeamF = epO[B] > 0 ? epS[B] / epO[B] : 1
    const nzaSkyF = sum(base.diffuse) > 0 ? sum(ob.diffuse) / sum(base.diffuse) : 1
    const epSkyF = epO[D] > 0 ? epS[D] / epO[D] : 1
    surfaces.push({
      surface: s.id, kind: s.kind, az: s.azimuth_deg, area_m2: s.area_m2,
      beam_kwh_m2: { nza_open: +sum(base.direct).toFixed(1), ep_open: +(epO[B] / 1000).toFixed(1), nza: +sum(ob.direct).toFixed(1), ep: +(epS[B] / 1000).toFixed(1) },
      beam_sunlit_fraction: { nza: +nzaBeamF.toFixed(3), ep: +epBeamF.toFixed(3), diff: +(nzaBeamF - epBeamF).toFixed(3) },
      sky_diffuse_ratio: { nza: +nzaSkyF.toFixed(3), ep: +epSkyF.toFixed(3), diff: +(nzaSkyF - epSkyF).toFixed(3) },
      sky_ir_coeff_ratio_ep: epO[IR] > 0 ? +(epS[IR] / epO[IR]).toFixed(3) : null, sky_view_ratio_nza: +sh.skyRatio(i).toFixed(3),
      gate_B1: Math.abs(nzaBeamF - epBeamF) <= 0.03, gate_B2: Math.abs(nzaSkyF - epSkyF) <= 0.03,
      gate_B3: Math.abs(sum(ob.direct) - epS[B] / 1000) <= Math.max(0.05 * epS[B] / 1000, 2),
    })
  })
  // Wall and window together (the document does not say where along the wall the window is; EnergyPlus's sits in the
  // middle): area-weighted per zone and azimuth.
  const facades: any[] = []
  for (const z of c.shaded.zones) for (const az of [...new Set(surfaces.filter((x) => x.surface.startsWith(`${z.id}_`) && x.az != null).map((x) => x.az))]) {
    const xs = surfaces.filter((x) => x.surface.startsWith(`${z.id}_`) && x.az === az)
    const A = xs.reduce((t, x) => t + x.area_m2, 0)
    const w = (f: (x: any) => number) => xs.reduce((t, x) => t + x.area_m2 * f(x), 0) / A
    const nzaF = w((x) => x.beam_kwh_m2.nza) / Math.max(1e-9, w((x) => x.beam_kwh_m2.nza_open)), epF = w((x) => x.beam_kwh_m2.ep) / Math.max(1e-9, w((x) => x.beam_kwh_m2.ep_open))
    const nzaS = w((x) => x.sky_diffuse_ratio.nza), epS = w((x) => x.sky_diffuse_ratio.ep)
    if (nzaF > 0.999 && epF > 0.999) continue
    facades.push({ zone: z.id, az, beam_sunlit_fraction: { nza: +nzaF.toFixed(3), ep: +epF.toFixed(3) }, sky_diffuse_ratio: { nza: +nzaS.toFixed(3), ep: +epS.toFixed(3) } })
  }
  const zones = c.shaded.zones.map((z, zi) => {
    const epz = (o: any) => o.zones[`Z${zi + 1}`]
    const kwh = (a: number[]) => a.reduce((t, x) => t + x, 0) / 1000
    const nH = rs.zones[zi].annual.heating_kwh - ro.zones[zi].annual.heating_kwh, nC = rs.zones[zi].annual.cooling_kwh - ro.zones[zi].annual.cooling_kwh
    const eH = kwh(epz(es.out).heating_wh) - kwh(epz(eo.out).heating_wh), eC = kwh(epz(es.out).cooling_wh) - kwh(epz(eo.out).cooling_wh)
    const ok = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.15 * Math.abs(b), 200)
    return {
      zone: z.id,
      heating_kwh: { nza_open: Math.round(ro.zones[zi].annual.heating_kwh), nza: Math.round(rs.zones[zi].annual.heating_kwh), ep_open: Math.round(kwh(epz(eo.out).heating_wh)), ep: Math.round(kwh(epz(es.out).heating_wh)) },
      cooling_kwh: { nza_open: Math.round(ro.zones[zi].annual.cooling_kwh), nza: Math.round(rs.zones[zi].annual.cooling_kwh), ep_open: Math.round(kwh(epz(eo.out).cooling_wh)), ep: Math.round(kwh(epz(es.out).cooling_wh)) },
      delta_heating_kwh: { nza: Math.round(nH), ep: Math.round(eH) }, delta_cooling_kwh: { nza: Math.round(nC), ep: Math.round(eC) },
      gate_B4: ok(nH, eH) && ok(nC, eC),
    }
  })
  const row = {
    case: c.name, energyplus: es.out.version, ep_s: { open: eo.s, shaded: es.s }, ep_warnings: es.out.warnings, ep_severe: es.out.severe, shading_surfaces: es.shading,
    nza_run_ms: { open: Math.round(tOpen), shaded: Math.round(tShaded), tables: Math.round(sh.results().ms) },
    not_placed: rs.obstructions?.not_placed, notes: es.input.notes.filter((n: string) => /Overshading/.test(n)), surfaces, facades, zones,
  }
  report.push(row)
  console.log(`\n== ${c.name}  EnergyPlus ${row.energyplus} ${es.s.toFixed(0)} s, ${es.shading} shading surfaces, ${es.out.warnings} warnings, ${es.out.severe} severe; NZA run ${row.nza_run_ms.open}/${row.nza_run_ms.shaded} ms (tables ${row.nza_run_ms.tables} ms)`)
  for (const s of surfaces) console.log(`${s.surface.padEnd(12)} beam ${String(s.beam_kwh_m2.nza).padStart(6)}/${String(s.beam_kwh_m2.ep).padStart(6)} kWh/m² (open ${s.beam_kwh_m2.nza_open}/${s.beam_kwh_m2.ep_open})  f_beam ${s.beam_sunlit_fraction.nza}/${s.beam_sunlit_fraction.ep}  sky ${s.sky_diffuse_ratio.nza}/${s.sky_diffuse_ratio.ep}  IR ${s.sky_view_ratio_nza}/${s.sky_ir_coeff_ratio_ep}  ${s.gate_B1 ? '' : 'B1✗'}${s.gate_B2 ? '' : 'B2✗'}${s.gate_B3 ? '' : 'B3✗'}`)
  for (const f of facades) console.log(`facade ${f.zone} ${f.az}°: f_beam ${f.beam_sunlit_fraction.nza}/${f.beam_sunlit_fraction.ep}  sky ${f.sky_diffuse_ratio.nza}/${f.sky_diffuse_ratio.ep}`)
  for (const z of zones) console.log(`zone ${z.zone}: Δheating ${z.delta_heating_kwh.nza}/${z.delta_heating_kwh.ep}  Δcooling ${z.delta_cooling_kwh.nza}/${z.delta_cooling_kwh.ep}  (heating ${JSON.stringify(z.heating_kwh)} cooling ${JSON.stringify(z.cooling_kwh)}) ${z.gate_B4 ? '' : 'B4✗'}`)
}
writeFileSync(outPath, JSON.stringify(report, null, 2))
