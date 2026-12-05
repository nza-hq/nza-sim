import { readFileSync } from 'node:fs'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { levelDocument, preflight, MONTHLY_OPTIONS } from '../frontend/src/sim2/run/seam'
import { runMonthly } from '../frontend/src/thermal/engine/monthly'
import { ModelDocument } from '../frontend/src/thermal/schema/model'
const [planPath, epw] = process.argv.slice(2)
const plan = upgradePlan(JSON.parse(readFileSync(planPath!, 'utf8')).plan)
const doc = levelDocument(ModelDocument.parse(buildDocument(plan).doc), 'fabric', 21)
const weather = await weatherFromBytes(new Uint8Array(readFileSync(epw!)), path.basename(epw!), 'local')
const pre = preflight(doc, weather, (await import('../frontend/src/sim2/run/library')).CONSTRUCTIONS)
const r = runMonthly(doc, weather.weather, pre.library, MONTHLY_OPTIONS)
if (process.env.TAU) for (const z of r.zones) { const d = doc.zones.find((x) => x.id === z.zone_id)!; console.log([d.name.padEnd(42), z.floor_m2.toFixed(0), z.tau_h.toFixed(1), (z.c_m_j_per_k / z.floor_m2 / 1000).toFixed(0), z.h_tr_w_per_k.toFixed(0), z.heating_kwh.toFixed(0)].join(' ')) }
const byKind: Record<string, number> = {}
const kindOf = new Map(doc.surfaces.map((s) => [s.id, s.kind + (s.zone_b === 'outside' || s.zone_b === 'ground' ? '' : ':' + s.zone_b.slice(0, 1))]))
for (const z of r.zones) for (const l of z.breakdown) { const k = `${l.surface_id ? kindOf.get(l.surface_id) : '-'}|${l.term}`; byKind[k] = (byKind[k] ?? 0) + l.kwh }
console.log(Object.entries(byKind).sort().map(([k, v]) => `${k} ${Math.round(v)}`).join('\n'))
