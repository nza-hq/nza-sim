/**
 * Student tower stress test (3 Dec 2026): CIBSE TM59 on a run written by student_tower_run.mts. Bedrooms and studios
 * are assessed as naturally ventilated (Criteria A and B) unless asked for mechanical; cluster kitchens as living
 * rooms/kitchens (A only); corridors at 28 °C. Outdoor dry bulb is read from the same weather file.
 *
 * Run from frontend/:  TM59_ARGS="<run.json>|<weather.epw>|natural|mechanical" npx vite-node ../scripts/student_tower_tm59.mts
 */
import { readFileSync } from 'node:fs'
import { assessTm59, type Tm59Room } from '../frontend/src/thermal/engine/tm59'

const [runPath, epwPath, vent] = (process.env.TM59_ARGS ?? '').split('|')
const run = JSON.parse(readFileSync(runPath!, 'utf8'))
const outdoor = readFileSync(epwPath!, 'utf8').split(/\r?\n/).slice(8).filter((l) => l.trim()).map((l) => Number(l.split(',')[6]))
const kindOf = (name: string): Tm59Room | null =>
  /^Bedroom/.test(name) ? 'bedroom' : /^Kitchen/.test(name) ? 'living_kitchen' : /corridor/i.test(name) ? 'corridor' : null
const rows: any[] = []
for (const z of run.zone_temps) {
  const kind = kindOf(z.name ?? '')
  if (!kind || !z.op) continue
  const r = assessTm59({ operative_c: z.op, outdoor_c: outdoor, kind, ventilation: (vent as any) || 'natural' })
  rows.push({ name: z.name, kind, pass: r.pass, a_h: r.a.hours, a_lim: +r.a.limit_hours.toFixed(1), b_h: r.b?.hours ?? null, b_lim: r.b?.limit_hours ?? null, max: +r.max_operative_c.toFixed(1) })
}
const by = (k: string) => rows.filter((r) => r.kind === k)
const summary = Object.fromEntries(['bedroom', 'living_kitchen', 'corridor'].map((k) => [k, { rooms: by(k).length, fail: by(k).filter((r) => !r.pass).length, fail_a: by(k).filter((r) => r.a_h > r.a_lim).length, fail_b: by(k).filter((r) => r.b_h != null && r.b_h > r.b_lim).length }]))
console.log(JSON.stringify({ summary, worst: rows.sort((a, b) => (b.b_h ?? b.a_h) - (a.b_h ?? a.a_h)).slice(0, 8), best: rows.filter((r) => r.kind === 'bedroom').slice(-3) }, null, 1))
