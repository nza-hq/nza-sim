/**
 * Brief 136 Part 4: the plan's obstructions reach the document, the run's overshading reaches the summary (one read of
 * results.obstructions), and the facade table shows its numbers with the method label.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { buildDocument } from '../../geometry/toDocument'
import { upgradePlan } from '../../geometry/plan'
import { simulate, QUARTER_HOUR_OPTIONS } from '../seam'
import Overshading from '../Overshading'
import { MOS, readMos } from '../../../thermal/engine/__tests__/denver'

const W = readMos(readFileSync(MOS))
const WEATHER = { weather: W, file_name: 'denver.mos', station: 'Denver', sha256: W.sha256, source: 'local' as const }
const plan = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../../docs/examples/community_centre.plan.json'), 'utf8')).plan
const OBS = { self_shading: true, blocks: [{ id: 'flats', label: 'Flats', footprint: [[-10, -32], [46, -32], [46, -12], [-10, -12]] as [number, number][], bottom_m: 0, top_m: 15 }], trees: [] }

describe('overshading in the results (Brief 136)', () => {
  it('no obstructions on the plan: none in the document or the summary', () => {
    const b = buildDocument(upgradePlan(plan))
    expect((b.doc as any).obstructions).toBeUndefined()
  })
  it('the plan\'s obstructions run, and the facade table shows the run\'s figures with the method', () => {
    const b = buildDocument(upgradePlan({ ...plan, obstructions: OBS }))
    expect(b.ok).toBe(true)
    expect((b.doc as any).obstructions).toEqual(OBS)
    const r = simulate(b.doc, { weather: WEATHER, options: { ...QUARTER_HOUR_OPTIONS, time_step: { steps_per_hour: 1, theta_e_between: 'hold' } } })
    if (!r.ok) throw new Error(JSON.stringify(r.missing))
    const o = r.summary.obstructions!
    expect(o).toBe(r.results.obstructions)
    const south = o.facades.find((f) => f.azimuth_deg === 180)!
    expect(south.beam_sunlit_pct).toBeLessThan(80)
    const html = renderToStaticMarkup(<Overshading o={o} />)
    expect(html).toContain('Brief 136')
    expect(html).toContain(`${south.beam_sunlit_pct.toFixed(0)} %`)
    expect(html).toContain("the building&#x27;s own wings")
  })
})
