import { readFileSync } from 'node:fs'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { levelDocument, preflight, MONTHLY_OPTIONS } from '../frontend/src/sim2/run/seam'
import { runMonthly } from '../frontend/src/thermal/engine/monthly'
import { CONSTRUCTIONS } from '../frontend/src/sim2/run/seam'
import { ModelDocument } from '../frontend/src/thermal/schema/model'
const [planPath, epw, level, heat] = process.argv.slice(2)
let plan = upgradePlan(JSON.parse(readFileSync(planPath!, 'utf8')).plan)
if (process.env.AIR) plan = { ...plan, building: { ...plan.building!, air_method: process.env.AIR as 'today' } }
const doc = levelDocument(ModelDocument.parse(buildDocument(plan).doc), level as 'fabric', heat ? Number(heat) : null)
const weather = await weatherFromBytes(new Uint8Array(readFileSync(epw!)), path.basename(epw!), 'local')
const pre = preflight(doc, weather, CONSTRUCTIONS)
const film = process.env.FILM ?? 'doe2'
const r = runMonthly(doc, weather.weather, pre.library, { ...MONTHLY_OPTIONS, outside_film: film as 'doe2' })
const kind = new Map(doc.surfaces.map((s) => [s.id, s.kind])); const by: Record<string, number> = {}
for (const z of r.zones) for (const l of z.breakdown) if (l.term === 'conduction' || l.term === 'sky_longwave') { const k = l.term + ':' + (kind.get(l.surface_id!) ?? '?'); by[k] = Math.round((by[k] ?? 0) + l.kwh) }
console.log(film, JSON.stringify(by))
