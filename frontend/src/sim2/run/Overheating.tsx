/**
 * Overheating by adaptive comfort (Dec 2026, Linzie 3 Dec 22:15: "Is there a way for us to calculate overheating …
 * maybe go with BB101 criteria for a classroom"). Shown in the results panel when the run has occupied rooms; the
 * figures are the run's own (`summary.overheating`, worked out in comfort.ts), the panel only picks which to show.
 *
 * The person picks the standard (BB101 2018 for schools, or CIBSE TM52) and the comfort category (I, II for new
 * build, III for a refurbishment). Each free-running room gets the three criteria and its result; rooms with cooling are
 * listed as not assessed by this method.
 */
import { useState } from 'react'
import type { OverheatingSummary } from './seam'
import { when } from './HeatingHours'
import './emitters.css'

type Method = 'bb101' | 'tm52'
type Category = 'I' | 'II' | 'III'
const n1 = (x: number) => x.toLocaleString('en-GB', { maximumFractionDigits: 1 })
const DAY0 = (d: number) => when(d * 24).replace(/, 00:00$/, '')

export function Overheating({ summary }: { summary: { overheating: OverheatingSummary | null } }) {
  const [method, setMethod] = useState<Method>('bb101')
  const [category, setCategory] = useState<Category>('II')
  const [info, setInfo] = useState(false)
  const [all, setAll] = useState(false)
  const oh = summary.overheating
  if (!oh) return null
  const free = oh.zones.filter((z) => !z.cooled)
  const rows = free.map((z) => ({ z, v: z.by_category[category][method] }))
  const failing = rows.filter((r) => !r.v.pass)
  const shown = all ? rows : rows.filter((r) => !r.v.pass || r.v.criterion1.hours > 0)
  const cooled = oh.zones.filter((z) => z.cooled)
  return (
    <section className="es" aria-label="Overheating">
      <h3>
        Overheating <i>estimate</i>
        <button type="button" className="rp-info" aria-expanded={info} onClick={() => setInfo((v) => !v)} aria-label="About the overheating figures">ⓘ</button>
      </h3>
      <div className="rp-controls">
        <label>Standard{' '}
          <select value={method} onChange={(e) => setMethod(e.target.value as Method)}>
            <option value="bb101">BB101 (2018), schools</option>
            <option value="tm52">CIBSE TM52</option>
          </select>
        </label>{' '}
        <label>Category{' '}
          <select value={category} onChange={(e) => setCategory(e.target.value as Category)}>
            <option value="I">I: high expectation (+2 K)</option>
            <option value="II">II: new build (+3 K)</option>
            <option value="III">III: refurbishment (+4 K)</option>
          </select>
        </label>
      </div>
      {info && (
        <div className="rp-note">
          <p>
            Adaptive comfort, as CIBSE TM52 sets it out and BB101 (2018) uses it for naturally ventilated teaching spaces.
            Each day's comfort temperature follows the running mean of the outdoor temperature over the days before
            (0.33 × running mean + 18.8 °C); the most a room should reach is that plus 2, 3 or 4 K for category I, II or
            III. ΔT is the room's operative temperature above that, rounded to the nearest degree, in occupied hours from
            1 May to 30 September. Occupied hours are those the room's occupancy profile is above zero.
          </p>
          <p>
            Criterion 1: hours with ΔT of 1 K or more, at most 40 (BB101) or 3 % of occupied hours (TM52). Criterion 2: on
            no day may the sum of ΔT over its occupied hours be more than 6. Criterion 3: ΔT may never exceed 4 K. BB101
            asks that criterion 1 is met and the others reported; TM52 fails a room that fails two of the three.
          </p>
          <p>
            BB101 asks for the CIBSE Design Summer Year (DSY1 2020s, high emissions, 50th percentile) for the site; the
            result is only as hot as the weather file the run uses ({oh.running_mean_c.length} days here). Rooms with
            cooling are not assessed by this method (they need PMV, CIBSE Guide A).
          </p>
        </div>
      )}
      <p className={failing.length ? 'rp-draft' : 'rp-none'}>
        {failing.length === 0
          ? `All ${rows.length} free-running occupied rooms pass ${method === 'bb101' ? 'BB101' : 'TM52'} at category ${category}.`
          : `${failing.length} of ${rows.length} free-running occupied rooms fail ${method === 'bb101' ? 'BB101' : 'TM52'} at category ${category}.`}
      </p>
      <table className="rp-table">
        <thead>
          <tr><th>Room</th><th title="Criterion 1: occupied hours 1 K or more above the maximum">Hours ≥ 1 K</th><th title="Criterion 2: worst day's weighted exceedance (limit 6)">Worst day</th><th title="Criterion 3: largest ΔT (limit 4 K)">Max ΔT</th><th>Highest °C</th><th>Result</th></tr>
        </thead>
        <tbody>
          {shown.map(({ z, v }) => (
            <tr key={z.id}>
              <td>{z.name || z.id}</td>
              <td className={v.criterion1.pass ? undefined : 'es-oh-fail'}>{n1(v.criterion1.hours)} <small>of {n1(v.criterion1.limit_hours)}</small></td>
              <td className={v.criterion2.pass ? undefined : 'es-oh-fail'}>{n1(v.criterion2.worst_day_we)}{v.criterion2.worst_day != null && v.criterion2.worst_day_we > 0 ? <small> {DAY0(v.criterion2.worst_day)}</small> : null}</td>
              <td className={v.criterion3.pass ? undefined : 'es-oh-fail'}>{v.criterion3.max_delta_k} K</td>
              <td>{Number.isFinite(v.max_operative_c) ? n1(v.max_operative_c) : '–'}</td>
              <td>{v.pass ? 'Pass' : <strong>Fail</strong>}{v.failed_count > 0 ? <small> ({v.failed_count} of 3 failed)</small> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > shown.length && <button type="button" className="rp-expand" onClick={() => setAll(true)}>Show all {rows.length} rooms ({rows.length - shown.length} never 1 K over)</button>}
      {cooled.length > 0 && <p className="rp-foot">Not assessed (cooled, so not free-running): {cooled.map((z) => z.name || z.id).join(', ')}.</p>}
    </section>
  )
}
