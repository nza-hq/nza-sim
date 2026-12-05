/**
 * Brief 139: future weather on Site, under the weather file. Three choices: the file as it is; the file morphed by
 * stated monthly change factors (Belcher, Hacker & Powell 2005, thermal/engine/morph.ts), named by source, scenario
 * and period; or the file is already future weather (a CIBSE TM49 DSY or TRY, which are EPW format), as stated.
 * NZA Sim ships no change factors (docs/briefs/active/139_future-weather.md): they are typed or pasted from a named source.
 */
import { useState } from 'react'
import type { Run } from './ResultsPanel'
import { changeFactors, FACTOR_COLUMNS } from './futureWeather'

export function FutureWeatherPick({ run }: { run: Run }) {
  const f = run.weather?.future ?? null
  const [mode, setMode] = useState<'none' | 'morph' | 'stated'>(f ? (f.kind === 'morphed' ? 'morph' : 'stated') : 'none')
  const [source, setSource] = useState(f?.kind === 'morphed' ? f.factors.source : '')
  const [scenario, setScenario] = useState(f?.kind === 'morphed' ? f.factors.scenario : '')
  const [period, setPeriod] = useState(f?.kind === 'morphed' ? f.factors.period : '')
  const [table, setTable] = useState('month,dt_mean_k,dt_max_k,dt_min_k,rh_points,solar_pct,wind_pct\n')
  const [stated, setStated] = useState(f?.kind === 'stated' ? f.stated : '')
  const [err, setErr] = useState<string | null>(null)
  const pick = (m: typeof mode) => { setMode(m); setErr(null); if (m === 'none' && f) run.setFuture(null) }
  const apply = () => {
    setErr(null)
    if (mode === 'stated') { run.setFuture({ kind: 'stated', stated }); return }
    try { run.setFuture({ kind: 'morph', factors: changeFactors(source, scenario, period, table) }) } catch (e) { setErr((e as Error).message) }
  }
  const error = err ?? run.futureError
  return (
    <div className="rp-future">
      <span className="rp-label">Future weather</span>
      <div className="rp-future-modes" role="radiogroup" aria-label="Future weather">
        <label><input type="radio" checked={mode === 'none'} onChange={() => pick('none')} /> As the file</label>
        <label><input type="radio" checked={mode === 'morph'} onChange={() => pick('morph')} /> Morph this file by stated change factors</label>
        <label><input type="radio" checked={mode === 'stated'} onChange={() => pick('stated')} /> This file is already future weather</label>
      </div>
      {mode === 'morph' && (
        <div className="rp-future-form">
          <p className="rp-note">Belcher, Hacker &amp; Powell (2005) shift and stretch, the method behind CIBSE TM49's future years. NZA Sim holds no climate projections: paste monthly changes (future minus baseline) from a source you name, for example UKCP18 (Met Office, Open Government Licence).</p>
          <input placeholder="Source, e.g. UKCP18 probabilistic projections" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source" />
          <input placeholder="Scenario, e.g. RCP8.5, 50th percentile" value={scenario} onChange={(e) => setScenario(e.target.value)} aria-label="Scenario" />
          <input placeholder="Period, e.g. 2050s (2040-2069) vs 1981-2010" value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Period" />
          <textarea rows={8} value={table} onChange={(e) => setTable(e.target.value)} aria-label="Monthly change factors" spellCheck={false} />
          <details><summary>Columns</summary><ul>{FACTOR_COLUMNS.map((c) => <li key={c.key}><code>{c.key}</code>: {c.what}</li>)}</ul><p>One line a month (Jan … Dec or 1 … 12). A blank cell is not stated: that variable is kept as in the file, and the run says so.</p></details>
        </div>
      )}
      {mode === 'stated' && (
        <div className="rp-future-form">
          <p className="rp-note">CIBSE TM49 design summer years and test reference years are EPW files; load yours above (they are licensed, so NZA Sim does not ship them), then say what it is.</p>
          <input placeholder="e.g. CIBSE TM49 London LWC DSY1 2050s high emissions 50th percentile" value={stated} onChange={(e) => setStated(e.target.value)} aria-label="What this file is" />
        </div>
      )}
      {mode !== 'none' && <button type="button" className="rp-btn" onClick={apply}>Use this weather</button>}
      {error && <p className="rp-error">{error}</p>}
    </div>
  )
}
