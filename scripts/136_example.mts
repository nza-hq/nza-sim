/**
 * Brief 136: the community centre example (docs/examples/community_centre.plan.json, an L-shaped block) with and
 * without overshading: its own wings (self_shading) and two neighbouring blocks, through the same seam the workspace
 * uses. Reports the facade summary, heating and cooling, and the time taken (performance gate P).
 *
 * Run from frontend/:  npx vite-node ../scripts/136_example.mts <weather.epw> [out.json]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { simulate, instantEstimate } from '../frontend/src/sim2/run/seam'
import { siteShading } from '../frontend/src/thermal/engine/obstructions'
import { RUN_OPTIONS } from '../frontend/src/sim2/run/seam'

const root = path.resolve(__dirname, '..')
const [epw, outPath] = process.argv.slice(2)
const plan = JSON.parse(readFileSync(path.join(root, 'docs/examples/community_centre.plan.json'), 'utf8'))
const built = buildDocument(upgradePlan(plan.plan))
if (!built.ok) throw new Error(JSON.stringify(built.issues))
const weather = await weatherFromBytes(new Uint8Array(readFileSync(epw)), path.basename(epw), 'local')

// The block is 0–36 m east, 0–30 m north (an L). Neighbours: a 15 m block 12 m to the south, a 9 m block 8 m to the east.
export const NEIGHBOURS = [
  { id: 'south_block', label: 'Flats to the south', footprint: [[-10, -32], [46, -32], [46, -12], [-10, -12]], bottom_m: 0, top_m: 15 },
  { id: 'east_block', label: 'Offices to the east', footprint: [[44, -5], [60, -5], [60, 35], [44, 35]], bottom_m: 0, top_m: 9 },
]
const open = built.doc as any
const shaded = { ...structuredClone(open), obstructions: { self_shading: true, blocks: NEIGHBOURS, trees: [] } }
const own = { ...structuredClone(open), obstructions: { self_shading: true, blocks: [], trees: [] } }

const row = (label: string, doc: any) => {
  const t0 = performance.now()
  const r = simulate(doc, { weather })
  const ms = performance.now() - t0
  if (!r.ok) throw new Error(`${label}: ${JSON.stringify(r.missing)}`)
  const s = r.summary
  return { label, run_ms: Math.round(ms), engine_run_ms: Math.round(r.results.run_ms), heating_kwh: Math.round(s.building.heating_kwh), cooling_kwh: Math.round(s.building.cooling_kwh), obstructions: r.results.obstructions ?? null }
}
// Warm up (JIT), then time each case.
row('warm', open)
const t0 = performance.now(); siteShading(structuredClone(shaded), weather.weather, RUN_OPTIONS.solar); const tables_ms = performance.now() - t0
const rows = [row('open', open), row('own wings', own), row('own wings + 2 neighbours', shaded)]
for (const r of rows) {
  console.log(`${r.label}: heating ${r.heating_kwh} kWh, cooling ${r.cooling_kwh} kWh, run ${r.run_ms} ms (engine ${r.engine_run_ms} ms)${r.obstructions ? `, tables ${Math.round(r.obstructions.ms)} ms` : ''}`)
  if (r.obstructions) for (const f of r.obstructions.facades) console.log(`   ${f.facade.padEnd(14)} ${f.area_m2.toFixed(0).padStart(5)} m²  beam sunlit ${f.beam_sunlit_pct.toFixed(1)} %  sky view ${f.sky_view_pct.toFixed(1)} %`)
  if (r.obstructions?.not_placed.length) console.log('   not placed:', r.obstructions.not_placed)
}
console.log(`tables alone (fresh document): ${tables_ms.toFixed(0)} ms`)
const monthly = (doc: any) => { const m = instantEstimate(doc, { weather }); return m.ok ? { heating_kwh: Math.round(m.estimate.building.heating_kwh), cooling_kwh: Math.round(m.estimate.building.cooling_kwh), notes: m.estimate.notes.filter((n) => /Brief 136/.test(n)) } : m }
const mo = { open: monthly(open), shaded: monthly(shaded) }
console.log('monthly estimate:', JSON.stringify(mo))
if (outPath) writeFileSync(outPath, JSON.stringify({ tables_ms, rows: rows.map((r) => ({ ...r, obstructions: r.obstructions && { ...r.obstructions, surfaces: undefined } })), monthly: mo }, null, 2))
