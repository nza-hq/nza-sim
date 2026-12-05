/**
 * Brief 131: carbon, running cost, peak demand and solar PV, under "Energy used" in the results. Numbers only from the
 * run (seam `energy.accounts`, thermal/engine/accounts.ts); each block names its method and the source its inputs state.
 * Rule 9: every term of a carbon or cost total is its own line (end uses, standing charges, PV used on site, export).
 * A block the document does not state says so; a block with inputs missing lists them, with no number.
 */
import type { Summary } from './seam'

type Energy = Extract<NonNullable<Summary['energy']>, { ok: true }>
type Words = Record<string, string>

const n0 = (x: number) => Math.round(x).toLocaleString('en-GB')
const n1 = (x: number) => x.toLocaleString('en-GB', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const gbp = (x: number) => `${x < 0 ? '−' : ''}£${Math.abs(Math.round(x)).toLocaleString('en-GB')}`
const kg = (x: number) => `${x < 0 ? '−' : ''}${n1(Math.abs(x) / 1000)} t`
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const when = (p: { month: number; day: number; hour: number }) => `${p.day} ${MONTHS[p.month - 1]}, ${String(p.hour - 1).padStart(2, '0')}:00–${String(p.hour).padStart(2, '0')}:00`

function Missing({ items, what }: { items: { path: string; what: string }[]; what: string }) {
  return (
    <div className="rp-missing" role="status">
      <p>To show {what}, the building needs:</p>
      <ul>{items.map((m) => <li key={m.path + m.what}>{m.what}</li>)}</ul>
    </div>
  )
}

export function EnergyAccounts({ energy, fuelWords, endUseWords }: { energy: Energy; fuelWords: Words; endUseWords: Words }) {
  const a = energy.accounts
  const use = (u: string) => endUseWords[u] ?? u
  const fuel = (f: string) => fuelWords[f] ?? f
  const pv = a.pv?.ok ? a.pv : null
  const peakRow = (label: string, p: NonNullable<typeof a.peaks.electricity>) => (
    <tr key={p.what}>
      <td>{label}</td>
      <td>{n1(p.year.kw)}</td>
      <td>{when(p.year)}</td>
      <td className="rp-none">{p.year.lines.map((l) => `${l.what === 'pv_self_consumed' ? 'PV used on site' : use(l.what)} ${n1(l.kw)}`).join(' · ')}</td>
    </tr>
  )
  const anyPeak = a.peaks.electricity || a.peaks.gas
  return (
    <>
      <h3>Peak demand <i>estimate</i></h3>
      {anyPeak ? (
        <>
          <table className="rp-table">
            <thead><tr><th>Peak</th><th>kW</th><th>When</th><th>Made up of (kW)</th></tr></thead>
            <tbody>
              {a.peaks.electricity && peakRow('Electricity', a.peaks.electricity)}
              {a.peaks.grid_import && peakRow('Electricity from the grid (after PV)', a.peaks.grid_import)}
              {a.peaks.gas && peakRow('Gas', a.peaks.gas)}
            </tbody>
          </table>
          <table className="rp-table">
            <thead><tr><th>Month</th>{a.peaks.electricity && <th>Electricity kW</th>}{a.peaks.grid_import && <th>Grid kW</th>}{a.peaks.gas && <th>Gas kW</th>}</tr></thead>
            <tbody>
              {MONTHS.map((m, i) => (
                <tr key={m}>
                  <td>{m}</td>
                  {a.peaks.electricity && <td>{a.peaks.electricity.months[i] ? n1(a.peaks.electricity.months[i]!.kw) : '–'}</td>}
                  {a.peaks.grid_import && <td>{a.peaks.grid_import.months[i] ? n1(a.peaks.grid_import.months[i]!.kw) : '–'}</td>}
                  {a.peaks.gas && <td>{a.peaks.gas.months[i] ? n1(a.peaks.gas.months[i]!.kw) : '–'}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="rp-foot">Highest hour of delivered energy: {a.peaks.resolution}. Gas is the fuel the boilers draw, not their output.</p>
        </>
      ) : <p className="rp-none">No electricity or gas use.</p>}

      <h3>Solar PV <i>estimate</i></h3>
      {a.pv == null ? <p className="rp-none">No PV arrays stated (Systems, Carbon, cost and PV).</p> : !a.pv.ok ? <Missing items={a.pv.missing} what="solar PV" /> : (
        <>
          <div className="rp-totals">
            <div>
              <span className="rp-label">Generated</span>
              <span className="rp-metric">{n0(a.pv.ac_kwh)} <small>kWh a year (AC)</small></span>
              <span className="rp-sub">{n0(a.pv.arrays.reduce((s, x) => s + x.dc_kwp, 0) > 0 ? a.pv.ac_kwh / a.pv.arrays.reduce((s, x) => s + x.dc_kwp, 0) : 0)} kWh per kWp</span>
            </div>
            <div>
              <span className="rp-label">Where it goes</span>
              <span className="rp-sub">Used in the building {n0(a.pv.self_kwh)} kWh</span>
              <span className="rp-sub">Exported {n0(a.pv.export_kwh)} kWh</span>
              <span className="rp-sub">Electricity from the grid {n0(a.pv.grid_import_kwh)} kWh</span>
            </div>
          </div>
          <table className="rp-table">
            <thead><tr><th>Array</th><th>kWp</th><th>Tilt / facing</th><th>kWh/m² on plane</th><th>kWh AC</th></tr></thead>
            <tbody>
              {a.pv.arrays.map((x) => (
                <tr key={x.id}>
                  <td>{x.label || x.id}<span className="rp-eff"> · {x.module_type.replace('_', ' ')}, {x.mounting.replace('_', ' ')}</span></td>
                  <td>{n1(x.dc_kwp)}</td><td>{x.tilt_deg}° / {x.azimuth_deg}°</td><td>{n0(x.poa_kwh_m2)}</td><td>{n0(x.ac_kwh)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="rp-foot">
            {a.pv.method}. Irradiance: {a.pv.irradiance}. Used in the building each hour up to the building's electricity
            that hour; the rest exported. Not included: {a.pv.not_modelled.join(', ')}.
            {a.pv.arrays.some((x) => x.default_from) && ` Losses, inverter and DC/AC ratio from ${[...new Set(a.pv.arrays.map((x) => x.default_from).filter(Boolean))].join('; ')}.`}
          </p>
        </>
      )}

      <h3>Carbon <i>estimate</i></h3>
      {a.carbon == null ? <p className="rp-none">No carbon factors stated (Systems, Carbon, cost and PV).</p> : !a.carbon.ok ? <Missing items={a.carbon.missing} what="carbon" /> : (
        <>
          <div className="rp-totals">
            <div>
              <span className="rp-label">Operational carbon</span>
              <span className="rp-metric">{kg(a.carbon.total_kg)} <small>CO2e a year</small></span>
              <span className="rp-sub">{n1(a.carbon.kg_per_m2)} kgCO2e/m²</span>
            </div>
            <div>
              <span className="rp-label">By fuel</span>
              {a.carbon.by_fuel.map((f) => <span key={f.fuel} className="rp-sub">{fuel(f.fuel)} {kg(f.kg)}</span>)}
            </div>
          </div>
          <table className="rp-table">
            <thead><tr><th>Line</th><th>Fuel</th><th>kWh</th><th>tCO2e</th></tr></thead>
            <tbody>
              {a.carbon.lines.map((l) => <tr key={`${l.end_use}|${l.fuel}`}><td>{use(l.end_use)}</td><td>{fuel(l.fuel)}</td><td>{n0(l.kwh)}</td><td>{kg(l.kg)}</td></tr>)}
              {a.carbon.pv_self && <tr><td>PV used in the building</td><td>{fuel('electricity')}</td><td>−{n0(a.carbon.pv_self.kwh)}</td><td>{kg(a.carbon.pv_self.kg)}</td></tr>}
              {a.carbon.pv_export && <tr><td>PV exported (credit {a.carbon.pv_export.kg_per_kwh} kg/kWh)</td><td>{fuel('electricity')}</td><td>−{n0(a.carbon.pv_export.kwh)}</td><td>{kg(a.carbon.pv_export.kg)}</td></tr>}
              <tr><td><b>Total</b></td><td /><td /><td><b>{kg(a.carbon.total_kg)}</b></td></tr>
            </tbody>
          </table>
          <p className="rp-foot">
            Factors: {a.carbon.source}. {a.carbon.factors.map((f) => `${fuel(f.fuel)} ${f.kg_per_kwh} kg/kWh`).join(', ')}
            {a.carbon.electricity_monthly_kg_per_kwh && `; electricity by month ${a.carbon.electricity_monthly_kg_per_kwh.join(', ')} kg/kWh`}. {a.carbon.method}.
            {a.carbon.not_modelled.length > 0 && ` Stated but not used: ${a.carbon.not_modelled.join('; ')}.`}
          </p>
        </>
      )}

      <h3>Running cost <i>estimate</i></h3>
      {a.cost == null ? <p className="rp-none">No tariffs stated (Systems, Carbon, cost and PV).</p> : !a.cost.ok ? <Missing items={a.cost.missing} what="running cost" /> : (
        <>
          <div className="rp-totals">
            <div>
              <span className="rp-label">Running cost</span>
              <span className="rp-metric">{gbp(a.cost.total_gbp)} <small>a year</small></span>
              <span className="rp-sub">£{a.cost.gbp_per_m2.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/m²</span>
            </div>
            <div>
              <span className="rp-label">By fuel</span>
              {a.cost.by_fuel.map((f) => <span key={f.fuel} className="rp-sub">{fuel(f.fuel)} {gbp(f.gbp)}</span>)}
            </div>
          </div>
          <table className="rp-table">
            <thead><tr><th>Line</th><th>Fuel</th><th>kWh</th><th>£</th></tr></thead>
            <tbody>
              {a.cost.lines.map((l) => <tr key={`${l.end_use}|${l.fuel}`}><td>{use(l.end_use)}</td><td>{fuel(l.fuel)}</td><td>{n0(l.kwh)}</td><td>{gbp(l.gbp)}</td></tr>)}
              {a.cost.standing.map((s) => <tr key={`standing|${s.fuel}`}><td>Standing charge ({s.p_per_day} p/day × {s.days} days)</td><td>{fuel(s.fuel)}</td><td /><td>{gbp(s.gbp)}</td></tr>)}
              {a.cost.pv_self && <tr><td>PV used in the building (saved)</td><td>{fuel('electricity')}</td><td>−{n0(a.cost.pv_self.kwh)}</td><td>{gbp(a.cost.pv_self.gbp)}</td></tr>}
              {a.cost.pv_export && <tr><td>PV exported ({a.cost.pv_export.p_per_kwh} p/kWh)</td><td>{fuel('electricity')}</td><td>−{n0(a.cost.pv_export.kwh)}</td><td>{gbp(a.cost.pv_export.gbp)}</td></tr>}
              <tr><td><b>Total</b></td><td /><td /><td><b>{gbp(a.cost.total_gbp)}</b></td></tr>
            </tbody>
          </table>
          <p className="rp-foot">
            Tariffs: {a.cost.source}. {a.cost.rates.map((r) => `${fuel(r.fuel)} ${r.unit_p_per_kwh != null ? `${r.unit_p_per_kwh} p/kWh` : 'by time of day'}, ${r.standing_p_per_day} p/day`).join('; ')}
            {a.cost.electricity_tou && ` (electricity ${a.cost.electricity_tou.map((b) => `${b.from_hour}–${b.to_hour}h ${b.unit_p_per_kwh} p`).join(', ')})`}. {a.cost.method}.
            {a.cost.not_modelled.length > 0 && ` Stated but not used: ${a.cost.not_modelled.join('; ')}.`}
          </p>
        </>
      )}
    </>
  )
}
