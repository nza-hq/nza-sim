/**
 * 3 Dec 2026 (extended office stress test): the monthly estimate's 'iso13790_zones' coupling. Rooms that touch and
 * whose setpoints are within 4 K are worked as one zone (ISO 13790:2008 6.3.2); each room's lines still close, and what
 * rooms pass between them sums to nothing.
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseEpw } from '../epw'
import { runMonthly } from '../monthly'
import { REFEREE_OPTIONS } from '../model'
import { AIR_SPEC } from './airBox'
import { buildDocument } from '../../../sim2/geometry/toDocument'
import { upgradePlan } from '../../../sim2/geometry/plan'
import { levelDocument, preflight } from '../../../sim2/run/seam'
import { CONSTRUCTIONS } from '../../../sim2/run/library'
import { ModelDocument } from '../../schema/model'

const repo = (p: string) => fileURLToPath(new URL(`../../../../../${p}`, import.meta.url))
const W = await parseEpw(new Uint8Array(fs.readFileSync(repo(AIR_SPEC.weather.file))))
const plan = upgradePlan(JSON.parse(fs.readFileSync(repo('docs/examples/community_centre.plan.json'), 'utf8')).plan)
const doc = levelDocument(ModelDocument.parse(buildDocument(plan).doc), 'fabric', 21)
const lib = preflight(doc, { weather: W } as never, CONSTRUCTIONS).library
const base = { solar: REFEREE_OPTIONS.solar, glazing_solar: 'g_value' as const, internal_gains: 'none' as const }
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0)

describe('monthly estimate: rooms worked together (ISO 13790 6.3.2)', () => {
  const alone = runMonthly(doc, W, lib, base)
  const joined = runMonthly(doc, W, lib, { ...base, coupling: 'iso13790_zones' })
  it('every room\'s lines still close, and heat passed between rooms sums to nothing', () => {
    for (const z of joined.zones) expect(Math.abs(sum(z.breakdown.map((l) => l.kwh)))).toBeLessThan(1e-6 * Math.max(1, z.heating_kwh))
    const inter = sum(joined.zones.flatMap((z) => z.breakdown.filter((l) => l.term === 'interzone' && l.surface_id == null).map((l) => l.kwh)))
    expect(Math.abs(inter)).toBeLessThan(1e-6)
    expect(joined.notes.some((n) => n.includes('6.3.2'))).toBe(true)
  })
  it('at one setpoint, a sunny room\'s spare heat warms the others: the building needs no more heat than rooms alone', () => {
    const h = (r: typeof alone) => sum(r.zones.map((z) => z.heating_kwh))
    expect(h(joined)).toBeLessThanOrEqual(h(alone) + 1e-6)
    expect(h(joined)).toBeGreaterThan(0.5 * h(alone))
  })
  it('the default is each room alone (no line between rooms)', () => {
    expect(alone.zones.every((z) => !z.breakdown.some((l) => l.term === 'interzone' && l.surface_id == null))).toBe(true)
  })
})
