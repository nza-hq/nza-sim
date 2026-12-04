/**
 * Brief 131: Systems, "Carbon, cost, PV": the building's carbon factors, tariffs and solar PV arrays. Every box starts
 * empty; "Use …" buttons fill only from a named source and write its name into the source line. Results (carbon, cost,
 * peak demand, PV) show under Energy used in the results panel.
 */
import { useEffect, useState } from 'react'
import { ENERGY_FUELS, type EnergyFuel } from '../../thermal/schema/energy'
import { carbonForYear, carbonFromToday, FUEL_NAMES, pvDefaults, type PlanEnergy, type PlanPvArray } from './energy'

export function NumIn({ value, unit, label, onCommit }: { value: number | null | undefined; unit?: string; label: string; onCommit: (v: number | null) => void }) {
  const [s, setS] = useState(value == null ? '' : String(value))
  useEffect(() => setS(value == null ? '' : String(value)), [value])
  return (
    <span className="gl-num">
      <input
        inputMode="decimal" aria-label={label} value={s} onChange={(e) => setS(e.target.value)}
        onBlur={() => { const t = s.trim(); if (t === '') { if (value != null) onCommit(null) } else if (Number.isFinite(Number(t)) && Number(t) !== value) onCommit(Number(t)) }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
      />
      {unit && <small>{unit}</small>}
    </span>
  )
}
function TextIn({ value, label, onCommit }: { value: string; label: string; onCommit: (v: string) => void }) {
  return <input className="gl-title-in" aria-label={label} placeholder="Where these figures come from" defaultValue={value} key={value} onBlur={(e) => e.target.value !== value && onCommit(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
}

export default function EnergyInputsPanel({ value, onChange }: { value: PlanEnergy | undefined; onChange: (e: PlanEnergy | undefined) => void }) {
  const e = value ?? {}
  const set = (q: Partial<PlanEnergy>) => onChange({ ...e, ...q })
  const carbon = e.carbon ?? null
  const cost = e.cost ?? null
  const pv = e.pv ?? []
  const [year, setYear] = useState(2026)
  const setPv = (id: string, q: Partial<PlanPvArray>) => set({ pv: pv.map((a) => (a.id === id ? { ...a, ...q } : a)) })
  const newPv = () => {
    let k = pv.length + 1
    while (pv.some((a) => a.id === `pv_${k}`)) k++
    set({ pv: [...pv, { id: `pv_${k}`, name: `PV array ${k}`, dc_kwp: null, tilt_deg: null, azimuth_deg: null, module_type: 'standard', mounting: 'roof_mount', system_losses_pct: null, inverter_efficiency_pct: null, dc_ac_ratio: null, default_from: null }] })
  }
  const tariff = (f: EnergyFuel) => cost?.tariffs[f] ?? { unit_p_per_kwh: null, standing_p_per_day: null }
  const setTariff = (f: EnergyFuel, q: Partial<{ unit_p_per_kwh: number | null; standing_p_per_day: number | null }>) => set({ cost: { ...(cost ?? { source: '', tariffs: {}, electricity_tou: null, export_p_per_kwh: null }), tariffs: { ...(cost?.tariffs ?? {}), [f]: { ...tariff(f), ...q } } } })
  const bands = cost?.electricity_tou ?? []
  const setBands = (b: typeof bands) => set({ cost: { ...(cost ?? { source: '', tariffs: {}, export_p_per_kwh: null }), electricity_tou: b.length ? b : null } })

  return (
    <div className="gl-energy">
      <h4>Carbon factors</h4>
      <div className="gl-row"><span>Source</span><TextIn label="Carbon factors' source" value={carbon?.source ?? ''} onCommit={(v) => set({ carbon: { ...(carbon ?? { kg_per_kwh: {}, export_kg_per_kwh: null }), source: v } })} /></div>
      {ENERGY_FUELS.map((f) => (
        <div key={f} className="gl-row gl-typed"><span>{FUEL_NAMES[f]}</span><NumIn label={`${FUEL_NAMES[f]} carbon factor`} unit="kgCO2e/kWh" value={carbon?.kg_per_kwh[f]} onCommit={(v) => set({ carbon: { ...(carbon ?? { source: '', export_kg_per_kwh: null }), kg_per_kwh: { ...(carbon?.kg_per_kwh ?? {}), [f]: v } } })} /></div>
      ))}
      <div className="gl-row gl-typed"><span>PV export credit</span><NumIn label="PV export carbon credit" unit="kgCO2e/kWh" value={carbon?.export_kg_per_kwh} onCommit={(v) => set({ carbon: { ...(carbon ?? { source: '', kg_per_kwh: {} }), export_kg_per_kwh: v } })} /></div>
      <div className="gl-row">
        <button type="button" className="gl-btn quiet" onClick={() => set({ carbon: { ...carbonFromToday(), export_kg_per_kwh: carbon?.export_kg_per_kwh ?? null } })}>Use today's factors</button>
        <button type="button" className="gl-btn quiet" onClick={() => { const c = carbonForYear(year); set({ carbon: { source: c.source, kg_per_kwh: { ...(carbon?.kg_per_kwh ?? {}), ...c.kg_per_kwh }, export_kg_per_kwh: carbon?.export_kg_per_kwh ?? null } }) }}>Use UK grid for</button>
        <NumIn label="Year of the grid trajectory" value={year} onCommit={(v) => v != null && setYear(Math.round(v))} />
      </div>
      <p className="gl-hint">"Today's factors": data/carbonFactors.js (DESNZ 2024): electricity 0.207 is grid generation only (excludes T&D losses and well-to-tank), gas 0.183 combustion on gross CV (excludes well-to-tank); other fuels are left empty, as their values could not be verified. "UK grid for a year": the grid trajectory today's tool projects (electricity and gas only; other fuels keep what is typed). Monthly electricity factors can be stated in the document (energy.carbon.electricity_monthly_kg_per_kwh); no hourly grid factor is offered.</p>

      <h4>Tariffs</h4>
      <div className="gl-row"><span>Source</span><TextIn label="Tariffs' source" value={cost?.source ?? ''} onCommit={(v) => set({ cost: { ...(cost ?? { tariffs: {}, electricity_tou: null, export_p_per_kwh: null }), source: v } })} /></div>
      {ENERGY_FUELS.map((f) => (
        <div key={f} className="gl-row gl-typed"><span>{FUEL_NAMES[f]}</span>
          <NumIn label={`${FUEL_NAMES[f]} unit rate`} unit="p/kWh" value={tariff(f).unit_p_per_kwh} onCommit={(v) => setTariff(f, { unit_p_per_kwh: v })} />
          <NumIn label={`${FUEL_NAMES[f]} standing charge`} unit="p/day" value={tariff(f).standing_p_per_day} onCommit={(v) => setTariff(f, { standing_p_per_day: v })} />
        </div>
      ))}
      <div className="gl-row gl-typed"><span>PV export price</span><NumIn label="PV export price" unit="p/kWh" value={cost?.export_p_per_kwh} onCommit={(v) => set({ cost: { ...(cost ?? { source: '', tariffs: {}, electricity_tou: null }), export_p_per_kwh: v } })} /></div>
      <div className="gl-row"><span>Electricity by time of day</span><button type="button" className="gl-btn quiet" onClick={() => setBands([...bands, { from_hour: bands.length ? bands[bands.length - 1].to_hour % 24 : 0, to_hour: 24, unit_p_per_kwh: 0 }])}>+ Band</button></div>
      {bands.map((b, i) => (
        <div key={i} className="gl-row gl-typed">
          <NumIn label="Band from hour" unit="h from" value={b.from_hour} onCommit={(v) => v != null && setBands(bands.map((x, j) => (j === i ? { ...x, from_hour: Math.round(v) } : x)))} />
          <NumIn label="Band to hour" unit="h to" value={b.to_hour} onCommit={(v) => v != null && setBands(bands.map((x, j) => (j === i ? { ...x, to_hour: Math.round(v) } : x)))} />
          <NumIn label="Band unit rate" unit="p/kWh" value={b.unit_p_per_kwh} onCommit={(v) => v != null && setBands(bands.map((x, j) => (j === i ? { ...x, unit_p_per_kwh: v } : x)))} />
          <button type="button" className="gl-btn quiet" aria-label="Remove band" onClick={() => setBands(bands.filter((_, j) => j !== i))}>×</button>
        </div>
      ))}
      <p className="gl-hint">No tariff is filled in: type each fuel's unit rate and standing charge with their source. Time-of-day bands (clock hours, every day, on the weather file's standard time: British Summer Time is not applied) replace electricity's unit rate and must cover the 24 hours once.</p>

      <h4>Solar PV</h4>
      {pv.map((a) => (
        <div key={a.id} className="gl-pv">
          <div className="gl-row"><input className="gl-title-in" aria-label="PV array name" defaultValue={a.name} key={a.name} onBlur={(ev) => ev.target.value.trim() && ev.target.value !== a.name && setPv(a.id, { name: ev.target.value.trim() })} />
            <button type="button" className="gl-btn quiet" aria-label="Remove PV array" onClick={() => set({ pv: pv.filter((x) => x.id !== a.id) })}>×</button></div>
          <div className="gl-row gl-typed"><span>Size</span><NumIn label="kWp" unit="kWp" value={a.dc_kwp} onCommit={(v) => setPv(a.id, { dc_kwp: v })} /></div>
          <div className="gl-row gl-typed"><span>Tilt</span><NumIn label="Tilt" unit="° from flat" value={a.tilt_deg} onCommit={(v) => setPv(a.id, { tilt_deg: v })} /></div>
          <div className="gl-row gl-typed"><span>Faces</span><NumIn label="Azimuth" unit="° from true north (180 south)" value={a.azimuth_deg} onCommit={(v) => setPv(a.id, { azimuth_deg: v })} /></div>
          <div className="gl-row gl-librow"><span>Module</span>
            <select className="gl-sel" aria-label="Module type" value={a.module_type} onChange={(ev) => setPv(a.id, { module_type: ev.target.value as PlanPvArray['module_type'] })}>
              <option value="standard">Standard (−0.47 %/K)</option><option value="premium">Premium (−0.35 %/K, AR glass)</option><option value="thin_film">Thin film (−0.20 %/K)</option>
            </select>
            <select className="gl-sel" aria-label="Mounting" value={a.mounting} onChange={(ev) => setPv(a.id, { mounting: ev.target.value as PlanPvArray['mounting'] })}>
              <option value="roof_mount">On the roof (NOCT 49 °C)</option><option value="open_rack">Open rack (NOCT 45 °C)</option>
            </select>
          </div>
          <div className="gl-row gl-typed"><span>System losses</span><NumIn label="System losses" unit="%" value={a.system_losses_pct} onCommit={(v) => setPv(a.id, { system_losses_pct: v, default_from: null })} /></div>
          <div className="gl-row gl-typed"><span>Inverter</span><NumIn label="Inverter efficiency" unit="%" value={a.inverter_efficiency_pct} onCommit={(v) => setPv(a.id, { inverter_efficiency_pct: v, default_from: null })} /><NumIn label="DC/AC ratio" unit="DC/AC" value={a.dc_ac_ratio} onCommit={(v) => setPv(a.id, { dc_ac_ratio: v, default_from: null })} /></div>
          <div className="gl-row"><button type="button" className="gl-btn quiet" onClick={() => setPv(a.id, pvDefaults())}>Use PVWatts defaults</button>{a.default_from && <small>{a.default_from}</small>}</div>
        </div>
      ))}
      <button type="button" className="gl-btn quiet" onClick={newPv}>+ PV array</button>
      <p className="gl-hint">PVWatts v5's method, hour by hour on the weather file. "Use PVWatts defaults": 14 % losses, 96 % inverter, DC/AC 1.1 (Dobos 2014). Shading of the panels is not included.</p>
    </div>
  )
}
