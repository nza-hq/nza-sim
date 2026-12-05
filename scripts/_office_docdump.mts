import { readFileSync } from 'node:fs'
import { buildDocument } from '../frontend/src/sim2/geometry/toDocument'
import { upgradePlan } from '../frontend/src/sim2/geometry/plan'
const plan = upgradePlan(JSON.parse(readFileSync(process.argv[2]!, 'utf8')).plan)
const b = buildDocument(plan)
const d = b.doc as any
const agg = new Map<string, { n: number; a: number }>()
for (const s of d.surfaces) {
  const k = `${s.kind}|${s.zone_b === 'outside' || s.zone_b === 'ground' ? s.zone_b : 'zone'}|${s.construction_ref?.key}|${s.construction_ref?.u_value_override ?? ''}`
  const x = agg.get(k) ?? { n: 0, a: 0 }; x.n++; x.a += s.area_m2; agg.set(k, x)
}
for (const [k, v] of [...agg].sort()) console.log(k.padEnd(80), v.n, v.a.toFixed(1))
console.log('zones', d.zones.length, d.zones.filter((z: any) => z.conditioning === 'unconditioned').map((z: any) => [z.name, z.area_m2, z.height_m, z.infiltration_ach]))
console.log('heights', [...new Set(d.zones.map((z: any) => `${z.floor}:${z.height_m}`))].join(' '))
console.log('tb', JSON.stringify(d.building.thermal_bridging))
