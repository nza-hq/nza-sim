/**
 * The input screens for Briefs 130, 132, 135, 136, 137 and 138 (capabilities.ts holds their plan form and how each is
 * written into the model document). Each sits where Linzie's rules put it: the system's own panel (Systems is energy),
 * the space type (Spaces is demand), Shape's rooms (openings between rooms) and Site (what shades the building).
 * Every box starts empty, each has its unit and where its figure comes from; library choices are dropdowns; sections
 * start closed unless something is stated in them. What the run refuses is said in plain words in the results
 * (sim2/run/capabilityWords.ts).
 */
import { useState } from 'react'
import { NumIn } from './EnergyInputsPanel'
import { MONTHS, type Plan, type PlanSystem, type SpaceType, floorsOf } from './plan'
import {
  type ChPoint, DIMMING_KINDS, type HpPoint, HP_LIBRARY_NAMES, INTERZONE_KINDS, type PlanCurve, type PlanDimming, type PlanInterzone, type PlanLossPlace,
  type PlanObstruction, type PlanObstructions, type PlanPipe, type PlanStoreLoss, type PlanTree, type SpaceDaylight, type SpaceMoisture,
  buildingCentre, newCurve, newDaylight, newMoisture, newPipe, placedFootprint,
} from './capabilities'
import { HEAT_PUMP_LIBRARY } from '../../thermal/schema/model'
import { PEOPLE_LATENT_ASHRAE, PEOPLE_LATENT_SOURCE } from '../../thermal/engine/moisture'
import { EN14825_CD } from '../../thermal/engine/plantCurves'
import type { Summary } from '../run/seam'

type Opt = { key: string; name: string }
type Energy = Extract<NonNullable<Summary['energy']>, { ok: true }>

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => <div className="gl-row gl-typed"><span>{label}</span>{children}</div>
const N = ({ label, value, unit, set }: { label: string; value: number | null | undefined; unit?: string; set: (v: number | null) => void }) => (
  <Row label={label}><NumIn label={label} value={value ?? null} unit={unit} onCommit={set} /></Row>
)
function Sel<T extends string>({ label, value, options, set, empty }: { label: string; value: T | null | undefined; options: { key: T; name: string }[]; set: (v: T | null) => void; empty?: string }) {
  return (
    <div className="gl-row gl-librow"><span>{label}</span>
      <select className="gl-sel" aria-label={label} value={value ?? ''} onChange={(e) => set((e.target.value || null) as T | null)}>
        {empty !== undefined && <option value="">{empty}</option>}
        {options.map((o) => <option key={o.key} value={o.key}>{o.name}</option>)}
      </select>
    </div>
  )
}
const Months = ({ value, set, label }: { value: number[] | null | undefined; set: (v: number[] | null) => void; label: string }) => (
  <div className="gl-row gl-librow"><span>{label}</span>
    <span className="ap-months" role="group" aria-label={label}>{MONTHS.map((m, i) => {
      const on = !!value?.includes(i + 1)
      return <button key={m} type="button" title={m} aria-pressed={on} onClick={() => { const v = on ? (value ?? []).filter((x) => x !== i + 1) : [...(value ?? []), i + 1].sort((a, b) => a - b); set(v.length ? v : null) }}>{m[0]}</button>
    })}</span>
  </div>
)
const zonesOf = (plan: Plan): Opt[] => {
  const rooms = floorsOf(plan).flatMap((f) => f.rooms)
  return plan.zones.filter((z) => rooms.some((r) => r.zone === z.id)).map((z) => {
    const rs = rooms.filter((r) => r.zone === z.id)
    return { key: z.id, name: rs.length === 1 && rs[0]!.name !== z.name ? `${z.name} (${rs[0]!.name})` : z.name }
  })
}
const nextId = (pre: string, ids: string[]) => { let k = ids.length + 1; while (ids.includes(`${pre}${k}`)) k++; return `${pre}${k}` }

// ─── Systems: performance curve, losses, coil, dimming ──────────────────────────────────────────────────────────
function PlaceInputs({ value, set, zones, label }: { value: PlanLossPlace | null; set: (v: PlanLossPlace | null) => void; zones: Opt[]; label: string }) {
  return <>
    <Sel label={label} value={value?.kind ?? null} empty="Not set" set={(k) => set(k === 'zone' ? { kind: 'zone', zone_id: null } : k === 'fixed' ? { kind: 'fixed', ambient_c: null } : k === 'outdoor' ? { kind: 'outdoor' } : null)}
      options={[{ key: 'zone', name: 'In a room (warms it)' }, { key: 'fixed', name: 'An unheated space at a stated temperature' }, { key: 'outdoor', name: 'Outdoors' }]} />
    {value?.kind === 'zone' && <Sel label="Room" value={value.zone_id} empty="Choose" options={zones} set={(z) => set({ kind: 'zone', zone_id: z })} />}
    {value?.kind === 'fixed' && <N label="Space at" unit="°C" value={value.ambient_c} set={(v) => set({ kind: 'fixed', ambient_c: v })} />}
  </>
}

function CurveInputs({ x, service, set, energy }: { x: PlanSystem; service: 'heating' | 'cooling'; set: (q: Partial<PlanSystem>) => void; energy: Energy | null }) {
  const c = x.performance ?? null
  const setC = (q: Partial<PlanCurve>) => set({ performance: { ...c!, ...q } })
  const res = energy?.curves.find((k) => k.id === `${service}_${x.id}`)
  const hp = service === 'heating'
  return (
    <details className="ap-hw" open={!!c}>
      <summary>Performance curve</summary>
      <Sel label="Efficiency" value={c ? 'curve' : 'fixed'} options={[{ key: 'fixed', name: `Fixed all year (the library's ${hp ? 'SCOP' : 'SEER'})` }, { key: 'curve', name: hp ? 'Heat pump curve, hour by hour' : 'Chiller curve, hour by hour' }]}
        set={(v) => set({ performance: v === 'curve' ? newCurve(hp ? 'heat_pump' : 'chiller') : null })} />
      {c && c.kind === 'heat_pump' && <>
        <Sel label="Takes its heat from" value={c.heat_source ?? null} empty="Not set" options={[{ key: 'ambient_air', name: 'Outdoor air' }, { key: 'ambient_ground', name: 'Ground or water' }]} set={(v) => setC({ heat_source: v })} />
        {c.heat_source === 'ambient_ground' && <N label="Brine or water in" unit="°C" value={c.source_c} set={(v) => setC({ source_c: v })} />}
        <Sel label="Curve from" value={c.by ?? null} empty="Not set" options={[{ key: 'points', name: "Rated points (manufacturer's data)" }, { key: 'library', name: 'A published curve' }]} set={(v) => setC({ by: v })} />
        {c.by === 'library' && <Sel label="Published curve" value={c.library ?? null} empty="Choose" options={HEAT_PUMP_LIBRARY.map((k) => ({ key: k, name: HP_LIBRARY_NAMES[k] }))} set={(v) => setC({ library: v })} />}
        {c.by === 'library' && <p className="gl-hint">From Ruhnau, Hirth and Praktiknjo (2019), Scientific Data 6:189: COP from the lift (flow − source), fitted to manufacturers' EN 14511 points; COP only, so the output is the system's Output above. For heat pumps heating water.</p>}
        {c.by === 'points' && <PointsTable kind="heat_pump" rows={c.hp_points ?? []} set={(rows) => setC({ hp_points: rows as HpPoint[] })} />}
      </>}
      {c && c.kind === 'chiller' && <PointsTable kind="chiller" rows={c.ch_points ?? []} set={(rows) => setC({ ch_points: rows as ChPoint[] })} />}
      {c && <>
        <Sel label="Delivers to" value={c.delivers_to} empty="Not set" options={[{ key: 'water', name: 'Water (radiators, underfloor, chilled water)' }, { key: 'air', name: 'Room air (split, VRF)' }]} set={(v) => setC({ delivers_to: v })} />
        {c.kind === 'heat_pump' && c.delivers_to === 'water' && <>
          <Sel label="Weather compensation" value={c.flow_curve ? 'yes' : 'no'} options={[{ key: 'no', name: 'No (the design flow temperature)' }, { key: 'yes', name: 'Yes, flow falls as it gets milder' }]} set={(v) => setC({ flow_curve: v === 'yes' ? { outdoor_lo_c: null, flow_at_lo_c: null, outdoor_hi_c: null, flow_at_hi_c: null } : null })} />
          {c.flow_curve && <>
            <N label="Cold day: outdoor" unit="°C" value={c.flow_curve.outdoor_lo_c} set={(v) => setC({ flow_curve: { ...c.flow_curve!, outdoor_lo_c: v } })} />
            <N label="Cold day: flow" unit="°C" value={c.flow_curve.flow_at_lo_c} set={(v) => setC({ flow_curve: { ...c.flow_curve!, flow_at_lo_c: v } })} />
            <N label="Mild day: outdoor" unit="°C" value={c.flow_curve.outdoor_hi_c} set={(v) => setC({ flow_curve: { ...c.flow_curve!, outdoor_hi_c: v } })} />
            <N label="Mild day: flow" unit="°C" value={c.flow_curve.flow_at_hi_c} set={(v) => setC({ flow_curve: { ...c.flow_curve!, flow_at_hi_c: v } })} />
          </>}
        </>}
        <N label="Lowest steady output" unit="share, 0 to 1" value={c.min_modulation_ratio} set={(v) => setC({ min_modulation_ratio: v })} />
        <N label="Cycling loss (Cd)" unit={c.delivers_to ? `empty: ${EN14825_CD[c.delivers_to]}` : '0 to 1'} value={c.cd} set={(v) => setC({ cd: v })} />
        <p className="gl-hint">Below its lowest steady output it switches on and off, and loses by BS EN 14825's cycling formula. Cd left empty is BS EN 14825's default ({EN14825_CD.water} for water, {EN14825_CD.air} for room air), and the result says so. {(c.kind === 'chiller' || c.by === 'points') ? 'The points state the output at each temperature, so leave Output (Capacity) empty.' : ''}</p>
      </>}
      {res && <>
        <div className="gl-row"><span>In the year</span><span className="ap-setc">{res.seasonal != null ? `seasonal ${res.kind === 'heat_pump' ? 'COP' : 'EER'} ${res.seasonal.toFixed(2)}` : 'not running'}{res.stated_metric != null ? ` (library ${res.stated_metric})` : ''}; {Math.round(res.hours_running)} h running, {Math.round(res.hours_cycling)} h cycling{res.hours_outside_table > 0 ? `, ${Math.round(res.hours_outside_table)} h outside the table` : ''}</span></div>
        <p className="gl-hint">Method: {res.method}.</p>
      </>}
    </details>
  )
}
function PointsTable({ kind, rows, set }: { kind: 'heat_pump' | 'chiller'; rows: Array<HpPoint | ChPoint>; set: (r: Array<HpPoint | ChPoint>) => void }) {
  const cols: { k: string; name: string }[] = kind === 'heat_pump'
    ? [{ k: 'source_c', name: 'Source °C' }, { k: 'flow_c', name: 'Flow °C' }, { k: 'cop', name: 'COP' }, { k: 'capacity_kw', name: 'Output kW' }]
    : [{ k: 'outdoor_c', name: 'Outdoor °C' }, { k: 'eer', name: 'EER' }, { k: 'capacity_kw', name: 'Output kW' }]
  const blank = () => Object.fromEntries(cols.map((c) => [c.k, null])) as HpPoint | ChPoint
  return <>
    <table className="gl-points">
      <thead><tr>{cols.map((c) => <th key={c.k}>{c.name}</th>)}<th /></tr></thead>
      <tbody>{rows.map((r, i) => (
        <tr key={i}>
          {cols.map((c) => <td key={c.k}><NumIn label={`Point ${i + 1} ${c.name}`} value={(r as Record<string, number | null>)[c.k]} onCommit={(v) => set(rows.map((q, j) => (j === i ? { ...q, [c.k]: v } : q)))} /></td>)}
          <td><button type="button" className="gl-x small" title="Remove this point" onClick={() => set(rows.filter((_, j) => j !== i))}>×</button></td>
        </tr>
      ))}</tbody>
    </table>
    <div className="gl-row"><button type="button" className="gl-btn quiet" onClick={() => set([...rows, blank()])}>+ Rated point</button></div>
    <p className="gl-hint">{kind === 'heat_pump'
      ? "From the manufacturer's data sheet (BS EN 14511 test points such as A7/W35, A2/W35, A−7/W35, A7/W55): a full grid of source and flow temperatures, read between the points. A heat pump heating room air states its points at one indoor temperature (the Flow column)."
      : "From the manufacturer's data sheet: EER and cooling output at each outdoor temperature, read in a straight line between the points."}</p>
  </>
}

function LossInputs({ x, service, set, zones, schedules, energy }: { x: PlanSystem; service: 'heating' | 'dhw'; set: (q: Partial<PlanSystem>) => void; zones: Opt[]; schedules: Opt[]; energy: Energy | null }) {
  const sl = x.store_loss ?? null
  const setS = (q: Partial<PlanStoreLoss>) => set({ store_loss: { ...sl!, ...q } })
  const runs = x.pipework ?? []
  const setP = (id: string, q: Partial<PlanPipe>) => set({ pipework: runs.map((p) => (p.id === id ? { ...p, ...q } : p)) })
  const res = energy?.losses.filter((l) => l.system === x.name) ?? []
  return (
    <details className="ap-hw" open={!!sl || runs.length > 0}>
      <summary>Losses: {service === 'dhw' ? 'store and pipework' : 'pipework'}</summary>
      {service === 'dhw' && <>
        <Sel label="Store's standing loss" value={sl?.by ?? null} empty="Not stated (none counted)" options={[{ key: 'declared', name: 'Declared loss, kWh in 24 h (BS EN 12897, ErP label)' }, { key: 'ua', name: 'Heat loss coefficient, W/K' }, { key: 'insulation', name: 'From its insulation' }]}
          set={(v) => set({ store_loss: v ? { ...(sl ?? { location: null }), by: v } : null })} />
        {sl?.by === 'declared' && <N label="Declared loss" unit="kWh in 24 h" value={sl.declared_kwh_per_24h} set={(v) => setS({ declared_kwh_per_24h: v })} />}
        {sl?.by === 'ua' && <N label="Heat loss coefficient" unit="W/K" value={sl.ua_w_per_k} set={(v) => setS({ ua_w_per_k: v })} />}
        {sl?.by === 'insulation' && <>
          <N label="Outside area" unit="m²" value={sl.area_m2} set={(v) => setS({ area_m2: v })} />
          <N label="Insulation" unit="mm" value={sl.insulation_mm} set={(v) => setS({ insulation_mm: v })} />
          <N label="Its conductivity" unit="W/m·K" value={sl.conductivity_w_mk} set={(v) => setS({ conductivity_w_mk: v })} />
        </>}
        {sl && <PlaceInputs label="Store is" value={sl.location} zones={zones} set={(v) => setS({ location: v })} />}
        {sl && <p className="gl-hint">The declared figure is the cylinder's label or data sheet (measured at 65 °C in 20 °C air); it is scaled to the store temperature (Systems, Hot water, Stored at) and the air around it, each hour. From insulation: a flat layer with BS EN ISO 6946's surface resistance.</p>}
      </>}
      <h4>Pipework</h4>
      {runs.map((p) => (
        <div key={p.id} className="gl-pipe">
          <div className="gl-row"><input className="gl-title-in" aria-label="Pipe run name" defaultValue={p.label} key={`${p.id}-${p.label}`} onBlur={(e) => e.target.value.trim() && e.target.value !== p.label && setP(p.id, { label: e.target.value.trim() })} />
            <button type="button" className="gl-x small" title="Remove this run" onClick={() => set({ pipework: runs.filter((q) => q.id !== p.id) })}>×</button></div>
          <PlaceInputs label="Runs through" value={p.location} zones={zones} set={(v) => setP(p.id, { location: v })} />
          <Sel label="Length as" value={p.length_by} options={[{ key: 'm', name: 'Metres' }, { key: 'm_per_m2', name: 'Metres per m² of the room (in a room only)' }]} set={(v) => setP(p.id, { length_by: v ?? 'm' })} />
          <N label="Length" unit={p.length_by === 'm' ? 'm' : 'm per m²'} value={p.length} set={(v) => setP(p.id, { length: v })} />
          <N label="Mean water" unit="°C" value={p.water_c} set={(v) => setP(p.id, { water_c: v })} />
          <Sel label="Heat loss from" value={p.loss_by} options={[{ key: 'w_per_m_k', name: 'Stated W per metre per kelvin' }, { key: 'pipe', name: 'The pipe and its insulation (BS EN ISO 12241)' }]} set={(v) => setP(p.id, { loss_by: v ?? 'w_per_m_k' })} />
          {p.loss_by === 'w_per_m_k' ? <N label="Heat loss" unit="W/m·K" value={p.w_per_m_k} set={(v) => setP(p.id, { w_per_m_k: v })} /> : <>
            <N label="Pipe outside diameter" unit="mm" value={p.outside_diameter_mm} set={(v) => setP(p.id, { outside_diameter_mm: v })} />
            <N label="Insulation" unit="mm" value={p.insulation_mm} set={(v) => setP(p.id, { insulation_mm: v })} />
            <N label="Its conductivity" unit="W/m·K" value={p.conductivity_w_mk} set={(v) => setP(p.id, { conductivity_w_mk: v })} />
            <N label="Surface emissivity" unit="0 to 1" value={p.emissivity} set={(v) => setP(p.id, { emissivity: v })} />
          </>}
          <Sel label="Hot" value={p.runs} empty="Not set" options={[{ key: 'continuous', name: 'All the time (in its months)' }, { key: 'schedule', name: 'On a schedule' }]} set={(v) => setP(p.id, { runs: v, ...(v !== 'schedule' ? { schedule: null } : {}) })} />
          {p.runs === 'schedule' && <Sel label="Schedule" value={p.schedule ?? null} empty="Choose" options={schedules} set={(v) => setP(p.id, { schedule: v })} />}
          <Months label="Months hot" value={p.season_months} set={(v) => setP(p.id, { season_months: v })} />
        </div>
      ))}
      <div className="gl-row"><button type="button" className="gl-btn quiet" onClick={() => set({ pipework: [...runs, newPipe(nextId('p', runs.map((q) => q.id)), runs.length + 1)] })}>+ Pipe run</button></div>
      <p className="gl-hint">Each run's heat loss each hour from its water to the air around it. In a room it warms that room (a gain, shown on its own line); elsewhere it is lost. Months left empty: all year{service === 'heating' ? ' (a heating run hot all the time needs its months: the heating season)' : ''}.</p>
      {res.map((l) => <div key={l.label} className="gl-row"><span>{l.label}</span><span className="ap-setc">{Math.round(l.heat_kwh).toLocaleString('en-GB')} kWh lost{l.room ? `, ${Math.round(l.into_room_kwh).toLocaleString('en-GB')} into ${l.room}` : ''}; {Math.round(l.fuel_kwh).toLocaleString('en-GB')} kWh fuel</span></div>)}
      {res[0] && <p className="gl-hint">Method: {res[0].method}.</p>}
    </details>
  )
}

function DimmingInputs({ x, set, energy, plan }: { x: PlanSystem; set: (q: Partial<PlanSystem>) => void; energy: Energy | null; plan: Plan }) {
  const d = x.dimming ?? null
  const setD = (q: Partial<PlanDimming>) => set({ dimming: { ...d!, ...q } })
  const rooms = floorsOf(plan).flatMap((f) => f.rooms).filter((r) => r.systems?.lighting === x.id)
  const zoneIds = new Set(rooms.map((r) => r.zone))
  const res = energy?.lighting_controls.filter((l) => zoneIds.has(l.zone_id)) ?? []
  return (
    <details className="ap-hw" open={!!d || x.occupancy_fo != null}>
      <summary>Daylight dimming and sensors</summary>
      <Sel label="Daylight control" value={d?.kind ?? null} empty="None" options={DIMMING_KINDS} set={(k) => set({ dimming: k ? { ...(d ?? { setpoint_by: 'space_lux', lux: null, min_power_fraction: null, min_light_fraction: null, steps: null }), kind: k } : null })} />
      {d && <>
        <Sel label="Dims to" value={d.setpoint_by} options={[{ key: 'space_lux', name: "Each space type's light needed (lux)" }, { key: 'lux', name: 'A stated light level' }]} set={(v) => setD({ setpoint_by: v ?? 'space_lux' })} />
        {d.setpoint_by === 'lux' && <N label="Light level" unit="lux" value={d.lux} set={(v) => setD({ lux: v })} />}
        {(d.kind === 'continuous' || d.kind === 'continuous_off') && <>
          <N label="Least power when dimmed" unit="share, 0 to 1" value={d.min_power_fraction} set={(v) => setD({ min_power_fraction: v })} />
          <N label="Least light when dimmed" unit="share, 0 to 1" value={d.min_light_fraction} set={(v) => setD({ min_light_fraction: v })} />
        </>}
        {d.kind === 'stepped' && <N label="Steps (not counting off)" value={d.steps} set={(v) => setD({ steps: v == null ? null : Math.round(v) })} />}
        <p className="gl-hint">As EnergyPlus's Daylighting:Controls. The daylight in each room comes from its space type's Daylight (Spaces) and its windows on the drawing. A space type that already cuts its lighting by a fixed daylight factor must set that to 1, or the run refuses (it would be counted twice).</p>
      </>}
      <N label="Occupancy sensing (F_O)" unit="0 to 1" value={x.occupancy_fo} set={(v) => set({ occupancy_fo: v })} />
      <p className="gl-hint">EN 15193-1:2017's occupancy dependency factor, stated from its tables (for example about 0.9 for manual on, auto off in a classroom). It scales every lit hour. Empty: no sensors.</p>
      {res.length > 0 && <div className="gl-row"><span>In the year</span><span className="ap-setc">{Math.round(res.reduce((t, l) => t + l.kwh, 0)).toLocaleString('en-GB')} kWh; daylight saves {Math.round(res.reduce((t, l) => t + l.daylight_saving_kwh, 0)).toLocaleString('en-GB')}, sensors {Math.round(res.reduce((t, l) => t + l.occupancy_saving_kwh, 0)).toLocaleString('en-GB')}</span></div>}
      {res.length > 0 && <p className="gl-hint">Method: split-flux daylight under the CIE overcast sky, hour by hour from the weather file's illuminance, EnergyPlus's dimming equations (Brief 137).</p>}
    </details>
  )
}

/** Systems: the inputs on a system's own panel (heating, cooling, hot water, lighting). */
export function SystemCapabilityInputs({ plan, x, service, set, schedules, energy }: { plan: Plan; x: PlanSystem; service: string; set: (q: Partial<PlanSystem>) => void; schedules: Opt[]; energy: Energy | null }) {
  const zones = zonesOf(plan)
  return <>
    {(service === 'heating' || service === 'cooling') && <CurveInputs x={x} service={service} set={set} energy={energy} />}
    {service === 'cooling' && (
      <details className="ap-hw" open={x.coil_supply_c != null}>
        <summary>Moisture: the cooling coil</summary>
        <N label="Coil's leaving air" unit="°C" value={x.coil_supply_c} set={(v) => set({ coil_supply_c: v })} />
        <p className="gl-hint">The air leaving the cooling coil, from its data sheet or the design (often 12 to 14 °C). While cooling, the supply air is at most saturated at it, so the coil dries the room. Used in rooms whose space type states moisture (Spaces). Empty: the coil does not dry the air.</p>
      </details>
    )}
    {(service === 'heating' || service === 'dhw') && <LossInputs x={x} service={service} set={set} zones={zones} schedules={schedules} energy={energy} />}
    {service === 'lighting' && <DimmingInputs x={x} set={set} energy={energy} plan={plan} />}
  </>
}

// ─── Spaces: moisture and daylight (demand) ─────────────────────────────────────────────────────────────────────
export function SpaceCapabilityInputs({ sp, set, schedules }: { sp: SpaceType; set: (q: Partial<SpaceType>) => void; schedules: Opt[] }) {
  const m = sp.moisture ?? null
  const setM = (q: Partial<SpaceMoisture>) => set({ moisture: { ...m!, ...q } })
  const d = sp.daylight ?? null
  const setL = (q: Partial<SpaceDaylight>) => set({ daylight: { ...d!, ...q } })
  return <>
    <details className="ap-hw" open={!!m}>
      <summary>Moisture and humidity</summary>
      <Sel label="Moisture balance" value={m ? 'on' : 'off'} options={[{ key: 'off', name: 'Not worked out (as before)' }, { key: 'on', name: 'Worked out, hour by hour' }]} set={(v) => set({ moisture: v === 'on' ? newMoisture() : null })} />
      {m && <>
        <Sel label="People's activity" value={m.people_activity} empty="From the occupancy profile's latent heat" options={Object.entries(PEOPLE_LATENT_ASHRAE).map(([k, v]) => ({ key: k, name: `${v.label}, ${v.latent_w} W` }))} set={(v) => setM({ people_activity: v })} />
        <p className="gl-hint">The moisture people breathe out, as latent heat per person: {PEOPLE_LATENT_SOURCE}.</p>
        <h4>Other moisture</h4>
        {m.sources.map((s) => (
          <div key={s.id} className="gl-row gl-typed gl-srcrow">
            <input className="gl-title-in" aria-label="Moisture source name" defaultValue={s.label} key={`${s.id}-${s.label}`} onBlur={(e) => e.target.value.trim() && e.target.value !== s.label && setM({ sources: m.sources.map((q) => (q.id === s.id ? { ...q, label: e.target.value.trim() } : q)) })} />
            <NumIn label={`${s.label} grams an hour`} unit="g/h" value={s.g_per_h} onCommit={(v) => setM({ sources: m.sources.map((q) => (q.id === s.id ? { ...q, g_per_h: v } : q)) })} />
            <select className="gl-sel" aria-label={`${s.label} when`} value={s.schedule ?? ''} onChange={(e) => setM({ sources: m.sources.map((q) => (q.id === s.id ? { ...q, schedule: e.target.value || null } : q)) })}>
              <option value="">All the time</option>
              {schedules.map((o) => <option key={o.key} value={o.key}>{o.name}</option>)}
            </select>
            <button type="button" className="gl-x small" title="Remove" onClick={() => setM({ sources: m.sources.filter((q) => q.id !== s.id) })}>×</button>
          </div>
        ))}
        <div className="gl-row"><button type="button" className="gl-btn quiet" onClick={() => setM({ sources: [...m.sources, { id: nextId('m', m.sources.map((q) => q.id)), label: `Source ${m.sources.length + 1}`, g_per_h: null, schedule: null }] })}>+ Moisture source</button></div>
        <p className="gl-hint">Cooking, washing, plants, a pool: grams of water an hour in each room, on a schedule (Profiles) or all the time.</p>
        <h4>Humidity limits</h4>
        <Sel label="Dry the air" value={m.dehumidify?.control ?? null} empty="No limit" options={[{ key: 'max_rh', name: 'Above a relative humidity' }, { key: 'max_w', name: 'Above a moisture content' }, { key: 'shr', name: "At the coil's sensible heat ratio" }, { key: 'adp', name: "At the coil's apparatus dew point" }]}
          set={(v) => setM({ dehumidify: v ? { control: v, value: null, bypass_factor: null } : null })} />
        {m.dehumidify && <N label={{ max_rh: 'Above', max_w: 'Above', shr: 'Sensible heat ratio', adp: 'Apparatus dew point' }[m.dehumidify.control]} unit={{ max_rh: '% RH', max_w: 'kg/kg', shr: '0 to 1', adp: '°C' }[m.dehumidify.control]} value={m.dehumidify.value} set={(v) => setM({ dehumidify: { ...m.dehumidify!, value: v } })} />}
        {m.dehumidify?.control === 'adp' && <N label="Bypass factor" unit="0 to 1" value={m.dehumidify.bypass_factor} set={(v) => setM({ dehumidify: { ...m.dehumidify!, bypass_factor: v } })} />}
        <N label="Add moisture below" unit="% RH" value={m.humidify_min_rh} set={(v) => setM({ humidify_min_rh: v })} />
        <p className="gl-hint">What the rooms need: dried in the cooling hours, humidified in the heating hours. The cooling coil itself is on its cooling system (Systems). Empty: no limit.</p>
        <N label="Moisture capacity multiplier" unit="empty: 1" value={m.capacitance_multiplier} set={(v) => setM({ capacitance_multiplier: v })} />
        <p className="gl-hint">How much moisture the room's furnishings hold (EnergyPlus's humidity capacity multiplier). Empty: 1, EnergyPlus's default, said in the result.</p>
      </>}
    </details>
    <details className="ap-hw" open={!!d}>
      <summary>Daylight</summary>
      <Sel label="Daylight in the rooms" value={d ? 'on' : 'off'} options={[{ key: 'off', name: 'Not worked out' }, { key: 'on', name: 'Worked out, for lighting that dims' }]} set={(v) => set({ daylight: v === 'on' ? newDaylight() : null })} />
      {d && <>
        <N label="Working plane" unit="m above floor" value={d.working_plane_m} set={(v) => setL({ working_plane_m: v })} />
        <N label="Floor reflectance" unit="0 to 1" value={d.floor_reflectance} set={(v) => setL({ floor_reflectance: v })} />
        <N label="Wall reflectance" unit="0 to 1" value={d.wall_reflectance} set={(v) => setL({ wall_reflectance: v })} />
        <N label="Ceiling reflectance" unit="0 to 1" value={d.ceiling_reflectance} set={(v) => setL({ ceiling_reflectance: v })} />
        <N label="Ground outside" unit="0 to 1" value={d.ground_reflectance} set={(v) => setL({ ground_reflectance: v })} />
        <Sel label="Glass lets through" value={d.vt_by} options={[{ key: 'stated', name: 'A stated light transmittance (VT)' }, { key: 'ratio', name: "The glazing's g × a light-to-solar-gain ratio" }]} set={(v) => setL({ vt_by: v ?? 'stated' })} />
        <N label={d.vt_by === 'stated' ? 'Light transmittance' : 'Light-to-solar-gain ratio'} unit={d.vt_by === 'stated' ? '0 to 1' : 'ratio'} value={d.vt} set={(v) => setL({ vt: v })} />
        <N label="Dirt on the glass" unit="maintenance factor, 0 to 1" value={d.maintenance_factor} set={(v) => setL({ maintenance_factor: v })} />
        <N label="Obstruction opposite" unit="° above horizontal" value={d.obstruction_deg} set={(v) => setL({ obstruction_deg: v })} />
        <Sel label="Controlled from" value={d.points} empty="Not set" options={[{ key: 'one', name: 'One point, mid-depth' }, { key: 'two', name: 'Two points, a third and two thirds deep (half each)' }]} set={(v) => setL({ points: v })} />
        <p className="gl-hint">From the drawing, for each room: its window wall (the way the most glass faces), its depth (floor area ÷ that wall's length) and its windows' sill and head. Reflectances from the finishes (CIBSE LG10 typical: floor 0.2, walls 0.5, ceiling 0.7); light transmittance from the glazing's data sheet. Used only by lighting that dims to daylight (Systems, Lighting).</p>
      </>}
    </details>
  </>
}

// ─── Shape, Rooms: openings between rooms ───────────────────────────────────────────────────────────────────────
export function BetweenRooms({ plan, onChange, schedules }: { plan: Plan; onChange: (v: PlanInterzone[]) => void; schedules: Opt[] }) {
  const list = plan.between_rooms ?? []
  const zones = zonesOf(plan)
  const setO = (id: string, q: Partial<PlanInterzone>) => onChange(list.map((o) => (o.id === id ? { ...o, ...q } : o)))
  const hours: Opt[] = [{ key: 'always_on', name: 'Always open' }, ...schedules]
  return (
    <details className="gl-sec ap-hw" open={list.length > 0}>
      <summary>Openings between rooms {list.length ? `(${list.length})` : ''}</summary>
      {list.map((o) => {
        const t = o.transfer ?? null
        const setT = (q: Partial<NonNullable<PlanInterzone['transfer']>>) => setO(o.id, { transfer: { ...(t ?? { from: null, flow_ls: null, hours: null, balance: null }), ...q } })
        return (
          <div key={o.id} className="gl-pipe">
            <div className="gl-row"><input className="gl-title-in" aria-label="Opening name" defaultValue={o.label} key={`${o.id}-${o.label}`} onBlur={(e) => e.target.value.trim() && e.target.value !== o.label && setO(o.id, { label: e.target.value.trim() })} />
              <button type="button" className="gl-x small" title="Remove this opening" onClick={() => onChange(list.filter((q) => q.id !== o.id))}>×</button></div>
            <Sel label="Kind" value={o.kind} options={INTERZONE_KINDS} set={(k) => setO(o.id, { kind: k ?? 'door', ...(k === 'transfer' ? { transfer: t ?? { from: null, flow_ls: null, hours: null, balance: null } } : {}) })} />
            <Sel label="Between" value={o.zone_a} empty="Choose a room" options={zones} set={(v) => setO(o.id, { zone_a: v })} />
            <Sel label="And" value={o.zone_b} empty="Choose a room" options={zones.filter((z) => z.key !== o.zone_a)} set={(v) => setO(o.id, { zone_b: v })} />
            {o.kind !== 'transfer' && <>
              {o.kind === 'grille' ? <N label="Free area" unit="m²" value={o.free_area_m2} set={(v) => setO(o.id, { free_area_m2: v })} /> : <N label="Clear width" unit="m" value={o.width_m} set={(v) => setO(o.id, { width_m: v })} />}
              <N label="Height" unit="m" value={o.height_m} set={(v) => setO(o.id, { height_m: v })} />
              <N label="Discharge coefficient" unit="Cd, 0 to 1" value={o.cd} set={(v) => setO(o.id, { cd: v })} />
              <N label="Open by" unit="share, 0 to 1" value={o.open_fraction} set={(v) => setO(o.id, { open_fraction: v })} />
              <Sel label="Open when" value={o.hours ?? null} empty="Not set" options={hours} set={(v) => setO(o.id, { hours: v })} />
            </>}
            {o.kind !== 'transfer' && <Sel label="Also a stated flow" value={t ? 'yes' : 'no'} options={[{ key: 'no', name: 'No (warm and cool air swap only)' }, { key: 'yes', name: 'Yes, air pushed one way' }]} set={(v) => setO(o.id, { transfer: v === 'yes' ? { from: null, flow_ls: null, hours: null, balance: null } : null })} />}
            {t && <>
              <Sel label="Air comes from" value={t.from} empty="Choose" options={[{ key: 'a', name: zones.find((z) => z.key === o.zone_a)?.name ?? 'The first room' }, { key: 'b', name: zones.find((z) => z.key === o.zone_b)?.name ?? 'The second room' }]} set={(v) => setT({ from: v })} />
              <N label="Flow" unit="l/s" value={t.flow_ls} set={(v) => setT({ flow_ls: v })} />
              <Sel label="Flowing when" value={t.hours} empty="Not set" options={hours} set={(v) => setT({ hours: v })} />
              <Sel label="Air goes back by" value={t.balance} empty="Not set" options={[{ key: 'returns', name: 'The same flow coming back' }, { key: 'receiver_extract', name: "The receiving room's extract fan" }]} set={(v) => setT({ balance: v })} />
            </>}
          </div>
        )
      })}
      <div className="gl-row"><button type="button" className="gl-btn quiet" onClick={() => onChange([...list, { id: nextId('o', list.map((q) => q.id)), label: `Opening ${list.length + 1}`, kind: 'door', zone_a: null, zone_b: null, width_m: null, height_m: null, cd: null, open_fraction: null, hours: null, transfer: null }])}>+ Opening between rooms</button></div>
      <p className="gl-hint">Air through a door, grille or open link between two rooms on one floor: warm air out at the top, cool air back at the bottom, from their temperature difference (the bidirectional flow formula EnergyPlus's large openings use; Cd about 0.6 for a door). A stated transfer pushes air one way, like a transfer grille to an extract room. Rooms in one zone already share their air. The hours are a schedule (Profiles).</p>
    </details>
  )
}

// ─── Site: what shades the building ─────────────────────────────────────────────────────────────────────────────
const blankPlace = (plan: Plan) => ({ distance_m: null, bearing_deg: null, width_m: null, depth_m: null, centre: buildingCentre(plan) })
export function ObstructionsEditor({ plan, onChange }: { plan: Plan; onChange: (v: PlanObstructions | undefined) => void }) {
  const o: PlanObstructions = plan.obstructions ?? { self_shading: false, blocks: [], trees: [] }
  const [, force] = useState(0)
  const put = (q: Partial<PlanObstructions>) => { const v = { ...o, ...q }; onChange(!v.self_shading && !v.blocks.length && !v.trees.length ? undefined : v); force((k) => k + 1) }
  const edit = <T extends PlanObstruction>(kind: 'blocks' | 'trees', id: string, q: Partial<T>) => {
    const xs = o[kind] as T[]
    put({ [kind]: xs.map((x) => {
      if (x.id !== id) return x
      const y = { ...x, ...q }
      return y.place ? { ...y, footprint: placedFootprint(y.place) } : y
    }) })
  }
  const ids = [...o.blocks, ...o.trees].map((x) => x.id)
  const rows = (kind: 'blocks' | 'trees') => (o[kind] as Array<PlanObstruction | PlanTree>).map((x) => {
    const p = x.place
    const setP = (q: Partial<NonNullable<PlanObstruction['place']>>) => edit(kind, x.id, { place: { ...(p ?? blankPlace(plan)), ...q } })
    const tr = kind === 'trees' ? (x as PlanTree) : null
    return (
      <div key={x.id} className="st-obst">
        <div className="st-obst-head">
          <input aria-label="Name" defaultValue={x.label ?? ''} key={`${x.id}-${x.label}`} placeholder={kind === 'trees' ? 'Tree' : 'Building'} onBlur={(e) => e.target.value !== (x.label ?? '') && edit(kind, x.id, { label: e.target.value })} />
          <button type="button" className="gl-x small" title="Remove" onClick={() => put({ [kind]: (o[kind] as PlanObstruction[]).filter((q) => q.id !== x.id) })}>×</button>
        </div>
        {!p && x.footprint.length >= 3 && <p className="st-hint">Placed by its corners ({x.footprint.length} points), not by distance and bearing.</p>}
        <div className="st-grid">
          <label>Distance<NumIn label="Distance from the building's centre" unit="m" value={p?.distance_m} onCommit={(v) => setP({ distance_m: v })} /></label>
          <label>Bearing<NumIn label="Bearing from north" unit="° from N" value={p?.bearing_deg} onCommit={(v) => setP({ bearing_deg: v })} /></label>
          <label>Width<NumIn label="Width across" unit="m" value={p?.width_m} onCommit={(v) => setP({ width_m: v })} /></label>
          <label>Depth<NumIn label="Depth along" unit="m" value={p?.depth_m} onCommit={(v) => setP({ depth_m: v })} /></label>
          <label>{kind === 'trees' ? 'Crown from' : 'Bottom'}<NumIn label={kind === 'trees' ? 'Crown bottom' : 'Bottom'} unit="m up" value={x.bottom_m} onCommit={(v) => edit(kind, x.id, { bottom_m: v ?? 0 })} /></label>
          <label>{kind === 'trees' ? 'Crown to' : 'Height'}<NumIn label={kind === 'trees' ? 'Crown top' : 'Height'} unit="m up" value={x.top_m || null} onCommit={(v) => edit(kind, x.id, { top_m: v ?? 0 })} /></label>
          {tr && <>
            <label>Sun through, in leaf<NumIn label="Transmittance in leaf" unit="0 to 1" value={tr.transmittance_summer} onCommit={(v) => edit<PlanTree>('trees', x.id, { transmittance_summer: v })} /></label>
            <label>Sun through, bare<NumIn label="Transmittance bare" unit="0 to 1" value={tr.transmittance_winter} onCommit={(v) => edit<PlanTree>('trees', x.id, { transmittance_winter: v })} /></label>
          </>}
        </div>
        {tr && <Months label="In leaf" value={tr.summer_months} set={(v) => edit<PlanTree>('trees', x.id, { summer_months: v ?? [] })} />}
        {(x.footprint.length < 3 || !(x.top_m > x.bottom_m)) && <p className="st-hint gl-warn">Needs its distance, bearing, width and depth, and a height above its bottom; until then it is left out.</p>}
      </div>
    )
  })
  return (
    <>
      <label className="st-field st-check">
        <span><input type="checkbox" checked={o.self_shading} onChange={(e) => put({ self_shading: e.target.checked })} /> The building's own wings shade it</span>
        <small>For an L, a T or a courtyard: each wing's walls and windows are shaded by the others.</small>
      </label>
      <SitePlan plan={plan} o={o} />
      <h3 className="st-sub">Neighbouring buildings and walls</h3>
      {rows('blocks')}
      <button type="button" className="gl-btn quiet" onClick={() => put({ blocks: [...o.blocks, { id: nextId('b', ids), label: '', footprint: [], bottom_m: 0, top_m: 0, place: blankPlace(plan) }] })}>+ Neighbouring building</button>
      <h3 className="st-sub">Trees</h3>
      {rows('trees')}
      <button type="button" className="gl-btn quiet" onClick={() => put({ trees: [...o.trees, { id: nextId('t', ids), label: '', footprint: [], bottom_m: 0, top_m: 0, transmittance_summer: null, transmittance_winter: null, summer_months: [], place: blankPlace(plan) }] })}>+ Tree</button>
      <p className="st-hint">Each is a box on the site: its centre the distance from the building's centre on the bearing (clockwise from north: 180 is due south), its width across that line and its depth along it, from the ground up. Measure them from a site plan or an aerial map. A tree's crown lets through the share of sun stated, in leaf in the months chosen and bare in the others (for example about 0.2 in leaf and 0.6 bare for a deciduous tree; state your source). Worked out by the hourly run's shading of each wall and window (Brief 136); the 3D view draws them.</p>
    </>
  )
}

/** A small site plan: the building's blocks, and each neighbour and tree, north up. */
function SitePlan({ plan, o }: { plan: Plan; o: PlanObstructions }) {
  const bs = floorsOf(plan)[0]?.blocks ?? []
  const all = [...bs.flat(), ...o.blocks.flatMap((b) => b.footprint), ...o.trees.flatMap((b) => b.footprint)]
  if (!bs.length) return null
  const xs = all.map((p) => p[0]), ys = all.map((p) => p[1])
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys)
  const pad = Math.max(x1 - x0, y1 - y0) * 0.08 + 2
  const W = 320, H = 200, k = Math.min(W / (x1 - x0 + 2 * pad), H / (y1 - y0 + 2 * pad))
  const P = (ring: [number, number][] | number[][]) => ring.map((p) => `${(p[0]! - x0 + pad) * k},${H - (p[1]! - y0 + pad) * k}`).join(' ')
  return (
    <svg className="st-siteplan" viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label="Site plan, north up">
      {bs.map((b, i) => <polygon key={`b${i}`} points={P(b)} fill="#235546" fillOpacity={0.25} stroke="#235546" />)}
      {o.blocks.filter((b) => b.footprint.length >= 3).map((b) => <polygon key={b.id} points={P(b.footprint)} fill="#A7AEB1" stroke="#6B7280" />)}
      {o.trees.filter((b) => b.footprint.length >= 3).map((b) => <polygon key={b.id} points={P(b.footprint)} fill="#6E9E62" fillOpacity={0.55} stroke="#4D7A43" />)}
      <text x={W - 14} y={16} fontSize={11} textAnchor="middle" fill="#6B7280">N ↑</text>
    </svg>
  )
}
