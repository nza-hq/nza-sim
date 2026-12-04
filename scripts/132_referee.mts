/**
 * Brief 132 referee (b): the hourly run's store and pipe losses against EnergyPlus's own WaterHeater:Mixed with its
 * loss to the zone. Spec and gates: validation/energyplus/132_distribution_spec.json (fixed before any run).
 *
 * The Brief 104 cooled room's rooms (west, middle, east), plain fabric, London weather. A hot water system's 1.5 kWh/24h
 * store (60 °C) stands in the west room; 30 m of its circulation (0.25 W/mK, 57.5 °C) runs through the east room. Two
 * cases: free (no heating or cooling) and heated (every room heated to 21 °C, no cooling); the heated case is run
 * again without the losses for each engine's fall in heating. Ours: runModel on the product's options
 * (QUARTER_HOUR_OPTIONS). EnergyPlus: the product's translator (toEnergyPlus) and runner.
 *
 * Run from frontend/:  ENERGYPLUS_DIR=... npx vite-node ../scripts/132_referee.mts <weather.epw> <out.json> [<runs dir>]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ModelDocument } from '../frontend/src/thermal/schema/model'
import { runModel } from '../frontend/src/thermal/engine/model'
import { readDistribution } from '../frontend/src/thermal/engine/results'
import { toEnergyPlus } from '../frontend/src/thermal/energyplus/toEnergyPlus'
import { QUARTER_HOUR_OPTIONS } from '../frontend/src/sim2/run/seam'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { cooledRoomDocument } from '../frontend/src/thermal/engine/__tests__/cooledRoom'
// @ts-expect-error plain JS module
import { runEnergyPlus } from '../frontend/plugins/energyplusRunner.js'

const root = path.resolve(__dirname, '..')
const [epwPath, outPath, runsArg] = process.argv.slice(2)
const runs = runsArg ?? path.join(os.tmpdir(), 'nza-132')
const SPEC = JSON.parse(readFileSync(path.join(root, 'validation/energyplus/132_distribution_spec.json'), 'utf8')).energyplus
const G = SPEC.gate
const wc = await weatherFromBytes(new Uint8Array(readFileSync(epwPath)), path.basename(epwPath), 'local')
const W = wc.weather

function build(kase: 'free' | 'heated', losses: boolean) {
  const { doc, lib } = cooledRoomDocument()
  const d: any = structuredClone(doc)
  for (const z of d.zones) z.setpoints = { ...z.setpoints, heat_c: kase === 'heated' ? 21 : null, cool_c: null }
  d.services.dhw.storage_setpoint_c = SPEC.store.store_c
  const west = d.zones[0].id, east = d.zones[d.zones.length - 1].id
  d.system_groups = [{ id: 'hw', service: 'dhw', zones: [west], enabled: true, share_pct: 100, source: 'electricity', efficiency_metric: 1 }]
  if (losses) {
    d.system_groups[0].store_loss = { loss: { declared_kwh_per_24h: SPEC.store.declared_kwh_per_24h }, location: { kind: 'zone', zone_id: west } }
    d.system_groups[0].pipework = [{ id: 'secondary', location: { kind: 'zone', zone_id: east }, length: { m: SPEC.pipe.length_m }, water_c: SPEC.pipe.water_c, loss: { w_per_m_k: SPEC.pipe.w_per_m_k }, runs: 'continuous' }]
  }
  return { doc: ModelDocument.parse(d), lib }
}

/** Water heater energy by EnergyPlus name, kWh a year, from the run's own hourly JSON. */
function waterHeaters(dir: string) {
  const j = JSON.parse(readFileSync(path.join(dir, 'eplusout_hourly.json'), 'utf8'))
  const out: Record<string, { heating_kwh: number; loss_kwh: number; mean_tank_c: number }> = {}
  j.Cols.forEach((c: any, k: number) => {
    const i = c.Variable.indexOf(':'), key = c.Variable.slice(0, i).toUpperCase(), name = c.Variable.slice(i + 1)
    const vals: number[] = j.Rows.map((r: any) => (Object.values(r)[0] as number[])[k])
    const o = (out[key] ??= { heating_kwh: 0, loss_kwh: 0, mean_tank_c: 0 })
    if (name === 'Water Heater Heating Energy') o.heating_kwh = vals.reduce((a, b) => a + b, 0) / 3.6e6
    if (name === 'Water Heater Heat Loss Energy') o.loss_kwh = vals.reduce((a, b) => a + b, 0) / 3.6e6
    if (name === 'Water Heater Tank Temperature') o.mean_tank_c = vals.reduce((a, b) => a + b, 0) / vals.length
  })
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v.heating_kwh || v.loss_kwh || v.mean_tank_c))
}

async function both(kase: 'free' | 'heated', losses: boolean) {
  const { doc, lib } = build(kase, losses)
  const ours = runModel(doc, W, lib, QUARTER_HOUR_OPTIONS)
  const input = toEnergyPlus(doc, W, lib, ours)
  const dir = path.join(runs, `${kase}_${losses ? 'losses' : 'none'}`)
  const ep = await runEnergyPlus({ ...input, epw: readFileSync(epwPath, 'utf8') }, dir)
  const rooms = input.zones.map((m, zi) => {
    const z = ours.zones[zi], e = ep.zones[m.ep_name.toUpperCase()]
    const sum = (a: ArrayLike<number>) => { let s = 0; for (let h = 0; h < a.length; h++) s += a[h]; return s }
    const mean = (a: ArrayLike<number>) => sum(a) / a.length
    const max = (a: ArrayLike<number>) => { let m = -Infinity; for (let h = 0; h < a.length; h++) m = Math.max(m, a[h]); return m }
    return {
      zone: m.zone_id,
      nza: { heating_kwh: z.annual.heating_kwh, mean_air_c: mean(z.hourly.theta_air_c), max_air_c: max(z.hourly.theta_air_c) },
      ep: { heating_kwh: e.heating_wh ? sum(e.heating_wh) / 1000 : 0, mean_air_c: mean(e.air_c), max_air_c: max(e.air_c) },
    }
  })
  return { rooms, losses: readDistribution(ours).map((l) => ({ id: l.id, kind: l.kind, zone_id: l.zone_id, kwh: l.kwh })), ep_heaters: losses ? waterHeaters(dir) : {}, warnings: ep.warnings, severe: ep.severe, notes: input.notes }
}

const r = { free: await both('free', true), heated: await both('heated', true), heated_none: await both('heated', false), free_none: await both('free', false) }
const pct = (a: number, b: number) => +((a / b - 1) * 100).toFixed(2)
const checks: { what: string; nza: number; ep: number; diff: number; gate: string; pass: boolean }[] = []
for (const k of ['free', 'heated'] as const) {
  const hs = Object.values(r[k].ep_heaters)
  for (const l of r[k].losses) {
    const name = Object.keys(r[k].ep_heaters).find((n) => n.includes(l.kind.toUpperCase()) && n.includes(l.id.toUpperCase()))!
    const e = r[k].ep_heaters[name]
    const d = pct(l.kwh, e.heating_kwh)
    checks.push({ what: `${k}: ${l.kind} ${l.id} annual loss, kWh`, nza: +l.kwh.toFixed(1), ep: +e.heating_kwh.toFixed(1), diff: d, gate: `±${G.annual_loss_pct} %`, pass: Math.abs(d) <= G.annual_loss_pct })
  }
  void hs
}
for (const room of r.free.rooms) {
  const dm = room.nza.mean_air_c - room.ep.mean_air_c, dx = room.nza.max_air_c - room.ep.max_air_c
  checks.push({ what: `free: ${room.zone} mean air, °C`, nza: +room.nza.mean_air_c.toFixed(2), ep: +room.ep.mean_air_c.toFixed(2), diff: +dm.toFixed(2), gate: `±${G.free_mean_air_k} K`, pass: Math.abs(dm) <= G.free_mean_air_k })
  checks.push({ what: `free: ${room.zone} highest air, °C`, nza: +room.nza.max_air_c.toFixed(2), ep: +room.ep.max_air_c.toFixed(2), diff: +dx.toFixed(2), gate: `±${G.free_max_air_k} K`, pass: Math.abs(dx) <= G.free_max_air_k })
}
r.heated.rooms.forEach((room, i) => {
  const base = r.heated_none.rooms[i]
  const fn = base.nza.heating_kwh - room.nza.heating_kwh, fe = base.ep.heating_kwh - room.ep.heating_kwh
  if (Math.abs(fe) < 1) return  // a room with no loss in it
  const d = pct(fn, fe)
  checks.push({ what: `heated: ${room.zone} fall in heating with the losses, kWh`, nza: +fn.toFixed(1), ep: +fe.toFixed(1), diff: d, gate: `±${G.heated_fall_pct} %`, pass: Math.abs(d) <= G.heated_fall_pct })
})
const report = {
  energyplus: '25.2', weather: { file: path.basename(epwPath), sha256: wc.sha256 }, gate: G, checks, all_pass: checks.every((c) => c.pass),
  reported_not_gated: {
    no_loss_gap: r.heated_none.rooms.map((x) => ({ zone: x.zone, nza_heating_kwh: +x.nza.heating_kwh.toFixed(1), ep_heating_kwh: +x.ep.heating_kwh.toFixed(1) })),
    free_no_loss: r.free_none.rooms.map((x) => ({ zone: x.zone, nza_mean: +x.nza.mean_air_c.toFixed(2), ep_mean: +x.ep.mean_air_c.toFixed(2), nza_max: +x.nza.max_air_c.toFixed(2), ep_max: +x.ep.max_air_c.toFixed(2) })),
    ep_heaters: { free: r.free.ep_heaters, heated: r.heated.ep_heaters },
  },
  runs: r,
}
writeFileSync(outPath, JSON.stringify(report, null, 1))
console.table(checks)
console.log(report.all_pass ? 'ALL GATES PASS' : 'SOME GATES FAIL')
