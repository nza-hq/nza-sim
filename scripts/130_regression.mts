/**
 * Brief 130: a document with no `performance` gives exactly today's numbers. Runs each example plan through the app's
 * own path (buildDocument → simulate, hourly results) and writes a canonical JSON of the summary and every system's
 * hourly fuel, so the output of this script on origin/main and on this branch can be compared byte for byte.
 *
 * Run from frontend/:  npx vite-node ../scripts/130_regression.mts <weather.epw> <out.json> <plan.json>...
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { simulate } from '../frontend/src/sim2/run/seam'

const [epw, outPath, ...plans] = process.argv.slice(2)
const weather = await weatherFromBytes(new Uint8Array(readFileSync(epw)), path.basename(epw), 'local')
const out: Record<string, unknown> = {}
const canon = (v: unknown): unknown => (v instanceof Float64Array || v instanceof Float32Array ? createHash('sha256').update(Buffer.from(v.buffer, v.byteOffset, v.byteLength)).digest('hex')
  : Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'run_ms' && k !== 'curves').map(([k, x]) => [k, canon(x)])) : v)
for (const p of plans) {
  const fx = JSON.parse(readFileSync(p, 'utf8'))
  const built = buildDocument(upgradePlan(fx.plan ?? fx))
  if (!built.ok) { out[path.basename(p)] = { build_issues: built.issues }; continue }
  const r = simulate(built.doc, { weather, hourly: true })
  out[path.basename(p)] = r.ok ? canon(r.summary) : { missing: r.missing }
}
const text = JSON.stringify(out)
writeFileSync(outPath, text)
console.log(path.basename(outPath), createHash('sha256').update(text).digest('hex'), text.length)
