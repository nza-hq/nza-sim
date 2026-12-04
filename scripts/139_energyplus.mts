/**
 * Brief 139 referee (b): the community centre example run by NZA Sim and by EnergyPlus on a present-day EPW and on
 * the same file morphed by the brief's TEST DELTAS (not a climate projection), written out as an EPW. Gates B0–B4 are
 * in docs/briefs/active/139_future-weather.md, written before this was first run.
 *
 * Run from frontend/:  npx vite-node ../scripts/139_energyplus.mts <base weather.epw> <out.json> [<runs dir>]
 * The morphed EPW is written only into the runs dir (a temp folder), never committed. Needs EnergyPlus (ENERGYPLUS_DIR).
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { morphedWeatherBytes, weatherFromBytes, weatherLabel, type WeatherChoice } from '../frontend/src/sim2/run/weather'
import { simulate } from '../frontend/src/sim2/run/seam'
import { energyPlusInput, energyPlusSummary } from '../frontend/src/sim2/run/energyplus'
import type { ChangeFactors } from '../frontend/src/thermal/engine/morph'
// @ts-expect-error plain JS module
import { runEnergyPlus } from '../frontend/plugins/energyplusRunner.js'

const root = path.resolve(__dirname, '..')
const [baseEpw, outPath, runsArg] = process.argv.slice(2)
const runs = runsArg ?? path.join(os.tmpdir(), 'nza-139')
mkdirSync(runs, { recursive: true })

const season = (m: number) => (m === 11 || m <= 1 ? 1.5 : m >= 5 && m <= 7 ? 2.5 : 2.0)
const TEST: ChangeFactors = {
  source: 'Brief 139 test deltas, not a climate projection', scenario: 'test', period: 'test',
  months: Array.from({ length: 12 }, (_, m) => ({ dt_mean_k: season(m), dt_max_k: season(m) + 0.5, dt_min_k: season(m) - 0.5, rh_points: -3, solar_pct: 4, wind_pct: -2 })),
}

const SITE_VARS = ['Site Outdoor Air Drybulb Temperature', 'Site Outdoor Air Dewpoint Temperature', 'Site Wind Speed', 'Site Diffuse Solar Radiation Rate per Area', 'Site Direct Solar Radiation Rate per Area']

/** EnergyPlus's own timestep site variables, from its Output:JSON TimeSeries files. */
function readSite(dir: string): { stamps: string[]; v: Record<string, number[]> } {
  const files = ['eplusout_detailed_zone.json', 'eplusout_timestep.json', 'eplusout_detailed_HVAC.json'].map((f) => path.join(dir, f)).filter(existsSync)
  for (const f of files) {
    const j = JSON.parse(readFileSync(f, 'utf8'))
    const idx: Record<string, number> = {}
    j.Cols.forEach((c: { Variable: string }, k: number) => { const name = c.Variable.slice(c.Variable.indexOf(':') + 1); if (SITE_VARS.includes(name)) idx[name] = k })
    if (Object.keys(idx).length < SITE_VARS.length) continue
    const stamps: string[] = [], v: Record<string, number[]> = Object.fromEntries(SITE_VARS.map((s) => [s, []]))
    for (const r of j.Rows) { const [stamp, vals] = Object.entries(r)[0] as [string, number[]]; stamps.push(stamp); for (const s of SITE_VARS) v[s].push(vals[idx[s]]) }
    return { stamps, v }
  }
  throw new Error(`no timestep site variables in ${dir}`)
}

const plan = JSON.parse(readFileSync(path.join(root, 'docs/examples/community_centre.plan.json'), 'utf8'))
const built = buildDocument(upgradePlan(plan.plan))
if (!built.ok) throw new Error(JSON.stringify(built.issues))
const doc = built.doc

async function one(label: string, weather: WeatherChoice, epwText: string) {
  const ours = simulate(doc, { weather })
  if (!ours.ok) throw new Error(`${label}: ${JSON.stringify(ours.missing)}`)
  const prep = energyPlusInput(doc, ours.results, { weather })
  if (!prep.ok) throw new Error(`${label}: ${JSON.stringify(prep.missing)}`)
  // The referee's extra outputs: EnergyPlus's own site weather at each timestep (not part of the product's input).
  const ep = structuredClone(prep.input.epjson) as any
  SITE_VARS.forEach((v, i) => { ep['Output:Variable'][`Referee site ${i + 1}`] = { key_value: 'Environment', variable_name: v, reporting_frequency: 'Timestep' } })
  const dir = path.join(runs, label)
  const out = await runEnergyPlus({ ...prep.input, epjson: ep, epw: epwText }, dir)
  const sum = energyPlusSummary(prep.doc, ours.results, prep.input, out, weather, 'systems')
  const warmest = ours.results.zones.reduce((bi, z, i, a) => (Math.max(...z.hourly.theta_air_c) > Math.max(...a[bi].hourly.theta_air_c) ? i : bi), 0)
  const hoursAbove = (a: ArrayLike<number>, t: number) => { let n = 0; for (let i = 0; i < a.length; i++) if (a[i] > t) n++; return n }
  const epZone = out.zones[prep.input.zones[warmest].ep_name.toUpperCase()]
  return {
    label, weather_label: weatherLabel(weather), ep_weather_label: sum.weather_label, severe: out.severe, warnings: out.warnings,
    heating_kwh: { nza: ours.summary.building.heating_kwh, ep: sum.building.heating_kwh },
    cooling_kwh: { nza: ours.summary.building.cooling_kwh, ep: sum.building.cooling_kwh },
    warmest_zone: { name: doc.zones[warmest].name, hours_above_25: { nza: hoursAbove(ours.results.zones[warmest].hourly.theta_air_c, 25), ep: hoursAbove(epZone.air_c, 25) } },
    site: readSite(dir), weather,
  }
}

const baseBytes = new Uint8Array(readFileSync(baseEpw))
const baseName = path.basename(baseEpw)
const morphed = await morphedWeatherBytes(baseBytes, baseName, TEST)
const morphedPath = path.join(runs, 'morphed.epw')  // temp only, never committed
writeFileSync(morphedPath, morphed.bytes)
const wBase = await weatherFromBytes(baseBytes, baseName, 'local')
const wFut = await weatherFromBytes(morphed.bytes, baseName, 'local', morphed.future)
const A = await one('base', wBase, new TextDecoder('latin1').decode(baseBytes))
const B = await one('morphed', wFut, new TextDecoder('latin1').decode(morphed.bytes))

// B1: EnergyPlus's site values at each hour's last timestep (HH:00) against our hourly values.
const n = wFut.weather.hours.count
function b1(run: typeof A, w: WeatherChoice) {
  const ends = run.site.stamps.map((s, k) => [s, k] as const).filter(([s]) => / \d\d:00:00$/.test(s)).map(([, k]) => k)
  if (ends.length !== n) throw new Error(`expected ${n} hour ends, found ${ends.length}`)
  const worst = (name: string, ours: ArrayLike<number>) => ends.reduce((m, k, h) => Math.max(m, Math.abs(run.site.v[name][k] - ours[h])), 0)
  const H = w.weather.hours
  return { dry_bulb_k: worst(SITE_VARS[0], H.dry_bulb), dew_point_k: worst(SITE_VARS[1], H.dew_point), wind_ms: worst(SITE_VARS[2], H.wind_speed) }
}
const sumOf = (a: number[]) => a.reduce((s, x) => s + x, 0)
const ourSun = (w: WeatherChoice) => ({ dif: sumOf(Array.from(w.weather.hours.diffuse_horizontal)), dir: sumOf(Array.from(w.weather.hours.direct_normal)) })
const epSun = (r: typeof A) => ({ dif: sumOf(r.site.v[SITE_VARS[3]]), dir: sumOf(r.site.v[SITE_VARS[4]]) })
const oS0 = ourSun(wBase), oS1 = ourSun(wFut), eS0 = epSun(A), eS1 = epSun(B)
const dH = { nza: B.heating_kwh.nza - A.heating_kwh.nza, ep: B.heating_kwh.ep - A.heating_kwh.ep }
const dC = { nza: B.cooling_kwh.nza - A.cooling_kwh.nza, ep: B.cooling_kwh.ep - A.cooling_kwh.ep }
const within = (d: { nza: number; ep: number }, tol: number) => Math.sign(d.nza) === Math.sign(d.ep) && Math.abs(d.nza - d.ep) <= tol * Math.abs(d.ep)
const B1 = { base: b1(A, wBase), morphed: b1(B, wFut) }
const B2 = { ours: { diffuse: oS1.dif / oS0.dif, direct: oS1.dir / oS0.dir }, ep: { diffuse: eS1.dif / eS0.dif, direct: eS1.dir / eS0.dir } }
const gates = {
  B0: { pass: A.severe === 0 && B.severe === 0, severe: [A.severe, B.severe] },
  B1: { pass: Math.max(B1.morphed.dry_bulb_k, B1.morphed.dew_point_k, B1.morphed.wind_ms) <= 0.01, ...B1 },
  B2: { pass: Math.abs(B2.ep.diffuse / B2.ours.diffuse - 1) <= 0.005 && Math.abs(B2.ep.direct / B2.ours.direct - 1) <= 0.005, ...B2 },
  B3: { pass: within(dH, 0.2), delta_heating_kwh: dH, gap_pct_of_ep: +(100 * (dH.nza - dH.ep) / Math.abs(dH.ep)).toFixed(1) },
  B4: { pass: within(dC, 0.3), delta_cooling_kwh: dC, gap_pct_of_ep: +(100 * (dC.nza - dC.ep) / Math.abs(dC.ep)).toFixed(1) },
}
const strip = (r: typeof A) => ({ ...r, site: undefined, weather: undefined })
const result = {
  source: 'scripts/139_energyplus.mts', base: { file: baseName, sha256: wBase.sha256 }, morphed_sha256: wFut.sha256, factors: TEST,
  month_stats: (await import('../frontend/src/thermal/engine/morph')).morphWeather(wBase.weather, TEST).months,
  sky_ir_change_pct: (await import('../frontend/src/thermal/engine/morph')).morphWeather(wBase.weather, TEST).sky_ir_change_pct,
  morph_notes: morphed.future.kind === 'morphed' ? morphed.future.notes : [],
  runs: [strip(A), strip(B)], gates,
}
writeFileSync(outPath, JSON.stringify(result, null, 1) + '\n')
console.log(JSON.stringify({ runs: result.runs, gates }, null, 1))
