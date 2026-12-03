import { readFileSync } from 'node:fs'
import path from 'node:path'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { upgradePlan } from '../frontend/src/sim2/geometry/plan'
import { weatherFromBytes } from '../frontend/src/sim2/run/weather'
import { instantEstimate, levelDocument } from '../frontend/src/sim2/run/seam'
import { ModelDocument } from '../frontend/src/thermal/schema/model'
const [planPath, epw, level, heat] = process.argv.slice(2)
let plan = upgradePlan(JSON.parse(readFileSync(planPath!, 'utf8')).plan)
if (process.env.AIR) plan = { ...plan, building: { ...plan.building!, air_method: process.env.AIR as 'today' } }
const doc = levelDocument(ModelDocument.parse(buildDocument(plan).doc), level as 'fabric', heat ? Number(heat) : null)
const weather = await weatherFromBytes(new Uint8Array(readFileSync(epw!)), path.basename(epw!), 'local')
const r = instantEstimate(doc, { weather })
if (!r.ok) throw new Error(JSON.stringify(r.missing))
console.log(JSON.stringify({ heating: Math.round(r.estimate.building.heating_kwh), cooling: Math.round(r.estimate.building.cooling_kwh), terms: Object.fromEntries(r.estimate.breakdown.map((b) => [b.term, Math.round(b.kwh)])), monthly: r.estimate.monthly.heating_kwh.map(Math.round) }))
