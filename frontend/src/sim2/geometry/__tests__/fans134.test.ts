/**
 * Brief 134: a ventilation system's fans as typed (pressure and efficiency, part-load curve, CO₂ demand) reach each
 * of its document entries, and a plan without them builds exactly the entries it did before.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildDocument } from '../toDocument'
import { upgradePlan } from '../plan'

const repo = (p: string) => new URL(`../../../../../${p}`, import.meta.url)
const plan = () => upgradePlan(JSON.parse(fs.readFileSync(repo('docs/examples/community_centre.plan.json'), 'utf8')).plan)
const entries = (p: any) => {
  const b = buildDocument(p)
  if (!b.ok) throw new Error(JSON.stringify(b.issues))
  return b.doc.zones.flatMap((z) => z.ventilation).filter((v) => v.id.startsWith('y_mvhr'))
}

describe('Brief 134: fans from the plan to the document', () => {
  it('without the new fields: no fan, no demand_co2, the template SFP as before', () => {
    const e = entries(plan())
    expect(e.length).toBeGreaterThan(0)
    for (const v of e) { expect('fan' in v).toBe(false); expect('demand_co2' in v).toBe(false); expect(v.sfp_w_per_l_s).not.toBeNull() }
  })
  it('pressure and efficiency replace the SFP; the curve and CO₂ demand carried', () => {
    const p: any = plan()
    const s = p.systems.find((x: any) => x.id.startsWith('y_mvhr') && x.service === 'ventilation')
    Object.assign(s, { runs: 'demand', demand_min: 0.3, schedule: 'always_on',
      fan: { pressure_pa: 300, total_efficiency: 0.6, extract_pressure_pa: 300, extract_total_efficiency: 0.6, part_load: 'affinity', static_fraction: 0.25 },
      demand_co2: { setpoint_ppm: 1000, outdoor_ppm: 400, l_s_per_person: 0.0052 } })
    const e = entries(p).filter((v) => v.id.startsWith(`${s.id}_vent`))
    expect(e.length).toBeGreaterThan(0)
    for (const v of e) {
      expect(v.sfp_w_per_l_s).toBeNull()
      expect(v.fan).toEqual({ pressure_pa: 300, total_efficiency: 0.6, extract_pressure_pa: 300, extract_total_efficiency: 0.6, part_load: 'affinity', static_fraction: 0.25 })
      expect(v.demand_co2).toEqual({ setpoint_ppm: 1000, outdoor_ppm: 400, l_s_per_person: 0.0052 })
    }
  })
})
