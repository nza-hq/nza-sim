/**
 * Brief 134: fans that follow the airflow. Each mechanical ventilation entry's fan electricity, hour by hour, from its
 * design power and the flow it moves.
 *
 * Design power, W = SFP × design flow, with the SFP either
 *   stated              `sfp_w_per_l_s` (W per l/s), as before Brief 134; or
 *   from pressure       SFP = Δp / η_total (CIBSE Guide B2 §5 / BS EN 16798-3:2017 §9 / EN 13779:2007 §6.6, W per
 *                       m³/s; ÷ 1000 for W per l/s), from `fan.pressure_pa` and `fan.total_efficiency` (fan × motor ×
 *                       drive). EnergyPlus's Fan:SystemModel 'TotalEfficiencyAndPressure' sizes the same way.
 * and its category from EN 13779:2007 Table 8 (SFP1 ≤ 500 … SFP7 > 4500 W per m³/s), shown, changing nothing.
 *
 * The flow each hour (ventilation.ts, with `demandShare` here for fans on demand):
 *   constant volume     continuous or to a schedule: the design flow for the share of the hour it runs (as before)
 *   demand, occupancy   the share of the zone's people present, never below the least share (Brief 114)
 *   demand, CO₂         the steady-state CO₂ balance of the people present, q = N·G / (C_set − C_out) (EN 16798-1:2019
 *                       Annex B.2; ASHRAE 62.1 Appendix C), one balance per room shared by its CO₂ entries, less the
 *                       outdoor air the room already gets: its air leakage and vents (the run's, ZoneResults.co2_air) and
 *                       its other ventilation entries. Under weather-driven air the leakage is worked out in each step
 *                       and is not counted (said in the method).
 *
 * Fan power at flow share f while running, P = P_design × c(f), c from `fan.part_load` (PART_LOAD below):
 *   not stated          c(f) = f: power in proportion to flow (constant SFP at every flow), as before Brief 134
 *   'affinity'          the fan laws with the duct static-pressure setpoint held, P ∝ Q·Δp with Δp = Δp_sp + (Δp_d −
 *                       Δp_sp)(Q/Q_d)²: c(f) = f·(s + (1 − s)·f²), s = `fan.static_fraction` (0: the cube law)
 *   'energyplus_vav'    EnergyPlus's Fan:VariableVolume example VAV fan curve (Engineering Reference, air system
 *                       fans; the same quartic the Fan:SystemModel example carries as a Curve:Quartic; the
 *                       Fan:VariableVolume form): 0.0407598940 + 0.08804497 f − 0.072926120 f² + 0.9437398230 f³
 *   'ashrae_90_1'       ASHRAE 90.1 Appendix G, Table G3.1.3.15 (VAV fan part-load, method 2): 0.0013 + 0.1470 f +
 *                       0.9506 f² − 0.0998 f³
 * Curves as published (the quartic is 0.99962 at f = 1, ASHRAE's 0.9991). At zero flow the fan is off (0 W), as in
 * EnergyPlus. A constant-volume fan runs at design power while it runs: a curve stated on it is not used (not_modelled).
 *
 * Not here: the fan's heat into the air (not modelled before Brief 134 either; named in each result).
 */
import type { ModelDocument } from '../schema/model'
import type { ZoneGains } from './gains'
import { flowLs, FLOW_BASES, VentilationError, type FlowBasis, type ZoneVentilation } from './ventilation'

type Vent = ModelDocument['zones'][number]['ventilation'][number]
export type PartLoad = 'affinity' | 'energyplus_vav' | 'ashrae_90_1'

const EP_VAV = [0.040759894, 0.08804497, -0.07292612, 0.943739823, 0] as const
const ASHRAE_G = [0.0013, 0.147, 0.9506, -0.0998] as const
const poly = (c: readonly number[], f: number) => c.reduce((s, k, i) => s + k * f ** i, 0)

export const PART_LOAD: Record<PartLoad, { label: (s: number | null) => string }> = {
  affinity: { label: (s) => s === 0 ? 'Fan affinity laws, pure cube law: P/P_d = (Q/Q_d)³' : `Fan affinity laws with the duct static-pressure setpoint held at ${+((s ?? 0) * 100).toFixed(1)} % of the design pressure: P/P_d = f·(s + (1 − s)·f²)` },
  energyplus_vav: { label: () => 'EnergyPlus Fan:VariableVolume example VAV fan curve (Engineering Reference, air system fans): 0.04076 + 0.08804 f − 0.07293 f² + 0.94374 f³' },
  ashrae_90_1: { label: () => 'ASHRAE 90.1 Appendix G, Table G3.1.3.15 VAV fan part-load: 0.0013 + 0.1470 f + 0.9506 f² − 0.0998 f³' },
}
export const PROPORTIONAL_LABEL = 'Power in proportion to flow (constant SFP at every flow), as before Brief 134'
export const CONSTANT_LABEL = 'Constant volume: design power while it runs'

/** The fan's power at flow share f (0 to 1) as a share of its design power. Zero flow: off. */
export function partLoadFraction(curve: PartLoad | null, f: number, s: number | null = null): number {
  if (!(f > 0)) return 0
  switch (curve) {
    case null: return f
    case 'affinity': return f * ((s ?? 0) + (1 - (s ?? 0)) * f * f)
    case 'energyplus_vav': return poly(EP_VAV, f)
    case 'ashrae_90_1': return poly(ASHRAE_G, f)
  }
}

/** SFP from the fan's total pressure (Pa) and total efficiency: Δp/η W per m³/s, returned in W per l/s. */
export const sfpFromPressure = (pa: number, eta: number) => pa / eta / 1000

/** EN 13779:2007 Table 8 category of an SFP (W per l/s in, as W per m³/s against the table). */
export function sfpCategory(wPerLs: number): string {
  const w = wPerLs * 1000
  const edges = [500, 750, 1250, 2000, 3000, 4500]
  const i = edges.findIndex((e) => w <= e)
  return `SFP${i < 0 ? 7 : i + 1}`
}

/** Brief 134: the entry is on CO₂ demand (enabled, runs on demand, `demand_co2` stated). */
const onCo2 = (v: Vent) => v.enabled && v.kind !== 'none' && v.runs === 'demand' && v.demand_co2 != null

/** The zone's entries in the order zoneVentilation works them: those on CO₂ demand last (they count the others' air). */
export function co2Order(list: readonly Vent[]): number[] {
  const i = list.map((_, j) => j)
  return [...i.filter((j) => !onCo2(list[j])), ...i.filter((j) => onCo2(list[j]))]
}

/**
 * One CO₂ balance per room (Brief 134): the outdoor air the room needs, N·G/(C_set − C_out), less the air it already
 * gets (its leakage and vents, `dilution`, from the run; and its other ventilation entries' flow while running), shared
 * by every entry on CO₂ demand in proportion to its design flow (the same share each). Entries on CO₂ demand in one
 * room must state the same three CO₂ figures. `earlier`: the room's entries worked out so far (zoneVentilation's).
 */
export interface Co2Room { design_m3s: number; other_m3s: Float64Array }
export function co2Room(doc: ModelDocument, zi: number, earlier: readonly { id: string; flow_m3s: number; running: Float64Array }[], people: number, dilution: ArrayLike<number> | null, H: number): Co2Room {
  const zone = doc.zones[zi]
  const co2 = zone.ventilation.map((v, j) => ({ v, j })).filter(({ v }) => onCo2(v))
  const first = co2[0].v.demand_co2!
  for (const { v, j } of co2.slice(1)) {
    const c = v.demand_co2!
    if (c.setpoint_ppm !== first.setpoint_ppm || c.outdoor_ppm !== first.outdoor_ppm || c.l_s_per_person !== first.l_s_per_person) {
      throw new VentilationError(`entries on CO₂ demand in one room share one balance: state the same figures as ventilation[${co2[0].j}]`, `zones[${zi}].ventilation[${j}].demand_co2`)
    }
  }
  let design = 0
  for (const { v } of co2) {
    if (v.flow_rate == null || v.flow_rate_basis == null || !(FLOW_BASES as readonly string[]).includes(v.flow_rate_basis)) continue  // refused in its own turn
    design += flowLs(v.flow_rate, v.flow_rate_basis as FlowBasis, { area_m2: zone.area_m2, height_m: zone.height_m, people: () => people }) / 1000
  }
  const co2Ids = new Set(co2.map(({ v }) => v.id))
  const other = new Float64Array(H)
  if (dilution) for (let h = 0; h < H; h++) other[h] = dilution[h]
  for (const e of earlier) if (!co2Ids.has(e.id)) for (let h = 0; h < H; h++) other[h] += e.flow_m3s * e.running[h]
  return { design_m3s: design, other_m3s: other }
}

/**
 * The flow share (0 to 1 of the design flow) of a fan on demand each hour, before its hours (ventilation.ts multiplies
 * by them). Occupancy: min(1, max(least, present)), Brief 114's. CO₂ (`room` from co2Room): the room's need, N·G/(C_set −
 * C_out) less the air it already gets, over its CO₂ entries' design flow, held between the least share and 1.
 * `q` the entry's design flow, m³/s; `occ` the zone's people at full presence and presence. The one place this share
 * is worked out: the run's heat (ventilation.ts) and the fans (below) both call it.
 */
export function demandShare(v: Vent, path: string, occ: { people: number; presence: Float64Array }, q: number, H: number, room?: Co2Room): Float64Array {
  const m = v.demand_min_fraction ?? 0
  const out = new Float64Array(H)
  const c = v.demand_co2
  if (c == null) {
    for (let h = 0; h < H; h++) out[h] = Math.min(1, Math.max(m, occ.presence[h]))
    return out
  }
  const p = `${path}.demand_co2`
  const { setpoint_ppm: cs, outdoor_ppm: co, l_s_per_person: g } = c
  if (cs == null || !Number.isFinite(cs)) throw new VentilationError('required: the CO₂ setpoint (ppm)', `${p}.setpoint_ppm`)
  if (co == null || !Number.isFinite(co)) throw new VentilationError('required: the outdoor CO₂ (ppm)', `${p}.outdoor_ppm`)
  if (!(cs > co)) throw new VentilationError('must be above the outdoor CO₂', `${p}.setpoint_ppm`)
  if (g == null || !(g > 0)) throw new VentilationError('required: the CO₂ each person gives off, l/s (above 0)', `${p}.l_s_per_person`)
  const perPerson = g / 1000 / ((cs - co) * 1e-6)  // m³/s of outdoor air per person present
  const design = room ? room.design_m3s : q
  for (let h = 0; h < H; h++) {
    const need = occ.people * occ.presence[h] * perPerson - (room ? room.other_m3s[h] : 0)
    out[h] = design > 0 ? Math.min(1, Math.max(m, need / design)) : m
  }
  return out
}

export interface FanResult {
  /** The ventilation entry's id; its kWh is the 'fans' end-use line of this id in this zone (readEntryKwh with the zone), its hourly power that line's. */
  id: string
  zone_id: string
  sfp_w_per_l_s: number
  sfp_from: 'stated' | 'pressure'
  /** The supply fan (MVHR) or the one fan (extract only); an MVHR's extract fan below. */
  pressure_pa: number | null
  total_efficiency: number | null
  extract_pressure_pa: number | null
  extract_total_efficiency: number | null
  /** EN 13779:2007 Table 8. */
  sfp_category: string
  design_flow_l_s: number
  design_w: number
  flow: 'constant' | 'demand_occupancy' | 'demand_co2'
  part_load: PartLoad | null
  static_fraction: number | null
  /** Hours the fan runs (any flow), and its mean flow share while it does. */
  hours_run: number
  mean_flow_share: number
  /** The method in words: design power, flow, part-load curve, and what is not counted. */
  method: string
}

/**
 * Each running mechanical entry's fan power hour by hour. `vent` from zoneVentilation (the run's), `gains` from
 * zoneGains (the people, for fans on demand). Refusals and not-modelled lines through the caller's lists.
 */
export function runFans(
  doc: ModelDocument, vent: ZoneVentilation[][], gains: (ZoneGains | null)[], H: number,
  miss: (path: string, message: string) => void, notModelled: { path: string; what: string }[],
  dilution?: readonly (ArrayLike<number> | null | undefined)[],
  leakage?: readonly ('counted' | 'not_counted' | null)[],
): { fans: FanResult[]; lines: { zone_id: string; entry_id: string; kwh: number; w: Float64Array }[] } {
  const fans: FanResult[] = []
  const lines: { zone_id: string; entry_id: string; kwh: number; w: Float64Array }[] = []
  doc.zones.forEach((z, zi) => z.ventilation.forEach((v, j) => {
    const p = `zones[${zi}].ventilation[${j}]`
    if (!v.enabled || v.kind === 'none') return
    if (v.kind === 'natural' && v.fan != null) notModelled.push({ path: `${p}.fan`, what: 'fan (natural ventilation has none)' })
    if (v.demand_co2 != null && v.runs !== 'demand') notModelled.push({ path: `${p}.demand_co2`, what: 'CO₂ demand control (the fans do not run on demand)' })
  }))
  vent.forEach((list, zi) => {
    for (const v of list) {
      if (v.kind === 'natural') continue
      const j = doc.zones[zi].ventilation.findIndex((x) => x.id === v.id)
      const e = doc.zones[zi].ventilation[j]
      const p = `zones[${zi}].ventilation[${j}]`
      const f = e.fan ?? null
      const pa = f?.pressure_pa ?? null, eta = f?.total_efficiency ?? null
      const epa = f?.extract_pressure_pa ?? null, eeta = f?.extract_total_efficiency ?? null
      const mvhr = e.kind === 'mvhr'
      // Review M3: an MVHR has two fans; its SFP is the supply's and the extract's Δp/η added. An extract-only system
      // has one fan (pressure_pa, total_efficiency); extract fields stated on it are listed, not used.
      const one = mvhr ? 'the supply fan' : 'the fan'
      let sfp: number
      if (pa != null || eta != null || (mvhr && (epa != null || eeta != null))) {
        if (e.sfp_w_per_l_s != null) { miss(`${p}.sfp_w_per_l_s`, 'state the SFP or the fan\'s pressure and efficiency, not both'); continue }
        if (pa == null || !(pa > 0)) { miss(`${p}.fan.pressure_pa`, `required: ${one}'s total pressure (Pa, above 0)`); continue }
        if (eta == null || !(eta > 0 && eta <= 1)) { miss(`${p}.fan.total_efficiency`, `required: ${one}'s fan × motor × drive efficiency (above 0, at most 1)`); continue }
        sfp = sfpFromPressure(pa, eta)
        if (mvhr) {
          if (epa == null || !(epa > 0)) { miss(`${p}.fan.extract_pressure_pa`, 'required: an MVHR has a supply and an extract fan; the extract fan\'s total pressure (Pa, above 0)'); continue }
          if (eeta == null || !(eeta > 0 && eeta <= 1)) { miss(`${p}.fan.extract_total_efficiency`, 'required: the extract fan\'s fan × motor × drive efficiency (above 0, at most 1)'); continue }
          sfp += sfpFromPressure(epa, eeta)
        }
      } else {
        const s = e.sfp_w_per_l_s
        const sp = `${p}.sfp_w_per_l_s`
        if (s == null || !Number.isFinite(s)) { miss(sp, 'required: the fans\' specific fan power (W per l/s)'); continue }
        if (!(s >= 0)) { miss(sp, 'must be ≥ 0'); continue }
        sfp = s
      }
      if (!mvhr && (epa != null || eeta != null)) notModelled.push({ path: `${p}.fan.extract_pressure_pa`, what: 'extract fan figures (an extract-only system has one fan: its pressure and efficiency)' })
      const demand = e.runs === 'demand'
      const curve = f?.part_load ?? null
      const sf = f?.static_fraction ?? null
      if (curve === 'affinity' && (sf == null || !(sf >= 0 && sf <= 1))) { miss(`${p}.fan.static_fraction`, 'required with the affinity laws: the duct static-pressure setpoint as a share of the design pressure (0 to 1; 0 is the cube law)'); continue }
      if (curve !== 'affinity' && sf != null) notModelled.push({ path: `${p}.fan.static_fraction`, what: 'static-pressure share (only with the affinity laws)' })
      if (!demand && curve != null) notModelled.push({ path: `${p}.fan.part_load`, what: 'part-load fan curve (the fans run at constant volume)' })
      const watts = sfp * v.flow_m3s * 1000
      const w = new Float64Array(H)
      let hours = 0, shareSum = 0
      if (demand) {
        const occ = gains[zi]?.occupancy
        if (!occ) { miss(`zones[${zi}].profile_refs.occupancy`, 'fans on demand follow the people: the zone needs an occupancy profile'); continue }
        const share = demandShare(e, p, occ, v.flow_m3s, H, e.demand_co2 != null ? co2Room(doc, zi, list, occ.people, dilution?.[zi] ?? null, H) : undefined)
        for (let h = 0; h < H; h++) {
          // running = hours × share (ventilation.ts); the hours are running ÷ share where the flow is above 0.
          // Not stated: power in proportion to flow, watts × running, exactly as before Brief 134.
          const on = share[h] > 0 ? v.running[h] / share[h] : 0
          w[h] = curve == null ? watts * v.running[h] : watts * on * partLoadFraction(curve, share[h], sf)
          if (on > 0) { hours += on; shareSum += on * share[h] }
        }
      } else {
        for (let h = 0; h < H; h++) { w[h] = watts * v.running[h]; hours += v.running[h]; shareSum += v.running[h] }
      }
      let kwh = 0
      for (let h = 0; h < H; h++) kwh += w[h]
      kwh /= 1000
      const flow: FanResult['flow'] = !demand ? 'constant' : e.demand_co2 != null ? 'demand_co2' : 'demand_occupancy'
      const power = pa == null ? `SFP ${sfp} W per l/s, stated (${mvhr ? 'both fans, supply and extract' : 'the fan'})`
        : mvhr ? `SFP = Δp/η of both fans: supply ${pa} Pa ÷ ${eta} + extract ${epa} Pa ÷ ${eeta} = ${sfp.toFixed(2)} W per l/s (CIBSE Guide B2 / BS EN 16798-3)`
        : `SFP = Δp/η of its one fan: ${pa} Pa ÷ ${eta} = ${sfp.toFixed(2)} W per l/s (CIBSE Guide B2 / BS EN 16798-3)`
      const co2Words = leakage?.[zi] === 'counted' ? 'less the air the room already gets (its air leakage and vents, from the run, and its other ventilation)'
        : leakage?.[zi] === 'not_counted' ? 'less its other ventilation; its air leakage is not counted (weather-driven air works it out within each step), so the flow is on the high side'
        : 'less its other ventilation; no air leakage given'
      const flowWords = flow === 'constant' ? 'constant volume' : flow === 'demand_co2' ? `flow on demand from one steady-state CO₂ balance per room of the people present (EN 16798-1 Annex B), ${co2Words}` : 'flow on demand following the people present'
      const curveWords = flow === 'constant' ? CONSTANT_LABEL : curve ? PART_LOAD[curve].label(sf) : PROPORTIONAL_LABEL
      fans.push({
        id: v.id, zone_id: doc.zones[zi].id, sfp_w_per_l_s: sfp, sfp_from: pa != null ? 'pressure' : 'stated', pressure_pa: pa, total_efficiency: eta, extract_pressure_pa: mvhr ? epa : null, extract_total_efficiency: mvhr ? eeta : null,
        sfp_category: sfpCategory(sfp), design_flow_l_s: v.flow_m3s * 1000, design_w: watts, flow, part_load: demand ? curve : null, static_fraction: curve === 'affinity' ? sf : null,
        hours_run: hours, mean_flow_share: hours > 0 ? shareSum / hours : 0,
        method: `${power}; ${flowWords}; ${curveWords}. Fan heat into the air not counted.`,
      })
      lines.push({ zone_id: doc.zones[zi].id, entry_id: v.id, kwh, w })
    }
  })
  return { fans, lines }
}
