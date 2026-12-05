/**
 * Dec 2026 (BB101 overheating): the run's overheating summary (seam.overheatingOf) and its panel, on the teaching block
 * example (docs/examples/teaching_block.plan.json), and the window rule's "open less when cold" reaching the document.
 * Temperatures are made up for the check (every hour the same), so the counts can be worked by hand.
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { buildDocument } from '../../geometry/toDocument'
import { upgradePlan } from '../../geometry/plan'
import { overheatingOf, type Summary } from '../seam'
import { Overheating } from '../Overheating'
import type { ModelResults } from '../../../thermal/engine/results'
import type { Weather } from '../../../thermal/engine/types'

const repo = (p: string) => fileURLToPath(new URL(`../../../../../${p}`, import.meta.url))
const plan = upgradePlan(JSON.parse(fs.readFileSync(repo('docs/examples/teaching_block.plan.json'), 'utf8')).plan)

/** A non-leap year of hours at a steady outdoor temperature (1 January a Monday, as the engine's calendar). */
function steadyWeather(te: number): Weather {
  const H = 8760, month = new Int8Array(H), day = new Int8Array(H), hour = new Int8Array(H)
  const ML = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  let i = 0
  for (let m = 0; m < 12; m++) for (let d = 0; d < ML[m]; d++) for (let h = 0; h < 24; h++) { month[i] = m + 1; day[i] = d + 1; hour[i] = h + 1; i++ }
  return { hours: { count: H, month, day, hour, dry_bulb: new Float64Array(H).fill(te) } } as unknown as Weather
}

describe('overheating summary (comfort.ts through the seam)', () => {
  const built = buildDocument(plan)
  if (!built.ok) throw new Error('teaching block does not build')
  const doc = built.doc as any
  const w = steadyWeather(15) // θrm 15 → θmax 26.75 (cat II)
  const results = { zones: doc.zones.map((z: any) => ({ zone_id: z.id, hourly: { theta_operative_c: new Float64Array(8760).fill(28) } })) } as unknown as ModelResults
  const oh = overheatingOf(doc, results, w)!

  it('lists every occupied room, classrooms with BB101 occupied hours (6 a weekday, 1 May to 30 September)', () => {
    expect(oh.zones.length).toBe(doc.zones.length)
    const c = oh.zones.find((z) => z.name === 'G classroom S1')!
    // 153 days from 1 May (day 120, a Tuesday in the engine's calendar) to 30 September: 109 weekdays × 6 hours.
    expect(c.occupied_hours).toBe(109 * 6)
    expect(c.cooled).toBe(false)
  })
  it('28 °C against 26.75: ΔT rounds to 1 in every occupied hour, so criterion 1 fails and 2 and 3 pass', () => {
    const c = oh.zones.find((z) => z.name === 'G classroom S1')!.by_category.II
    expect(c.bb101.criterion1.hours).toBe(654)
    expect(c.bb101.pass).toBe(false)
    expect(c.tm52.pass).toBe(true) // fails one of three
    expect(c.bb101.criterion2.worst_day_we).toBe(6)
    expect(oh.zones[0].by_category.III.bb101.criterion1.hours).toBe(0) // 27.75 + 0.25: rounds to 0
  })
  it('the panel shows the verdict the summary holds', () => {
    const html = renderToStaticMarkup(<Overheating summary={{ overheating: oh } as Pick<Summary, 'overheating'>} />)
    expect(html).toContain(`${oh.zones.length} of ${oh.zones.length} free-running occupied rooms fail BB101 at category II`)
  })
})

describe('window rule: open less when cold reaches the document', () => {
  it('carries the modulation onto each window control', () => {
    const MOD = { full_open_below_dk: 5, min_open_above_dk: 15, min_fraction: 0.1 }
    const p = { ...plan, spaces: plan.spaces.map((s) => (s.windows ? { ...s, windows: { ...s.windows, modulation: MOD } } : s)) }
    const b = buildDocument(p)
    expect(b.ok).toBe(true)
    const ctl = (b as any).doc.controls.filter((c: any) => c.target.kind === 'window')
    expect(ctl.length).toBeGreaterThan(0)
    for (const c of ctl) expect(c.modulation).toEqual(MOD)
  })
  it('carries the outdoor limit onto each window control, and none when not set', () => {
    const p = { ...plan, spaces: plan.spaces.map((s) => (s.windows ? { ...s, windows: { ...s.windows, open_min_outdoor_c: 12 } } : s)) }
    const ctl = ((buildDocument(p) as any).doc.controls as any[]).filter((c) => c.target.kind === 'window')
    for (const c of ctl) expect(c.open_min_outdoor_c).toBe(12)
    const none = ((buildDocument(plan) as any).doc.controls as any[]).filter((c) => c.target.kind === 'window')
    for (const c of none) expect(c.open_min_outdoor_c ?? null).toBeNull()
  })
})
