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
 *                       Annex B.2; ASHRAE 62.1 Appendix C), between the least share and the design flow. Only the fans'
 *                       air dilutes: air leakage is not counted (Brief 134 referee: EnergyPlus's CO₂ balance counts it,
 *                       +27 % outdoor air here at 0.5 ach; with no infiltration in EnergyPlus the two agree within 4 %)
 *
 * Fan power at flow share f while running, P = P_design × c(f), c from `fan.part_load` (PART_LOAD below):
 *   not stated          c(f) = f: power in proportion to flow (constant SFP at every flow), as before Brief 134
 *   'affinity'          the fan laws with the duct static-pressure setpoint held, P ∝ Q·Δp with Δp = Δp_sp + (Δp_d −
 *                       Δp_sp)(Q/Q_d)²: c(f) = f·(s + (1 − s)·f²), s = `fan.static_fraction` (0: the cube law)
 *   'energyplus_vav'    EnergyPlus's Fan:SystemModel example VAV fan curve (Input Output Reference 25.2 §1.43.1; the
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
import { VentilationError, type ZoneVentilation } from './ventilation'

type Vent = ModelDocument['zones'][number]['ventilation'][number]
export type PartLoad = 'affinity' | 'energyplus_vav' | 'ashrae_90_1'

const EP_VAV = [0.040759894, 0.08804497, -0.07292612, 0.943739823, 0] as const
const ASHRAE_G = [0.0013, 0.147, 0.9506, -0.0998] as const
const poly = (c: readonly number[], f: number) => c.reduce((s, k, i) => s + k * f ** i, 0)

export const PART_LOAD: Record<PartLoad, { label: (s: number | null) => string }> = {
  affinity: { label: (s) => s === 0 ? 'Fan affinity laws, pure cube law: P/P_d = (Q/Q_d)³' : `Fan affinity laws with the duct static-pressure setpoint held at ${+((s ?? 0) * 100).toFixed(1)} % of the design pressure: P/P_d = f·(s + (1 − s)·f²)` },
  energyplus_vav: { label: () => 'EnergyPlus Fan:SystemModel example VAV fan curve (I/O Reference 25.2 §1.43.1): 0.04076 + 0.08804 f − 0.07293 f² + 0.94374 f³' },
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

/**
 * The flow share (0 to 1 of the design flow) of a fan on demand each hour, before its hours (ventilation.ts multiplies
 * by them). Occupancy: min(1, max(least, present)), Brief 114's. CO₂: N·G/(C_set − C_out) over the design flow, held
 * between the least share and 1. `q` the design flow, m³/s; `occ` the zone's people at full presence and presence.
 * The one place this share is worked out: the run's heat (ventilation.ts) and the fans (below) both call it.
 */
export function demandShare(v: Vent, path: string, occ: { people: number; presence: Float64Array }, q: number, H: number): Float64Array {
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
  for (let h = 0; h < H; h++) out[h] = q > 0 ? Math.min(1, Math.max(m, (occ.people * occ.presence[h] * perPerson) / q)) : m
  return out
}

export interface FanResult {
  /** The ventilation entry's id; its kWh is the 'fans' end-use line of this id in this zone (readEntryKwh with the zone), its hourly power that line's. */
  id: string
  zone_id: string
  sfp_w_per_l_s: number
  sfp_from: 'stated' | 'pressure'
  pressure_pa: number | null
  total_efficiency: number | null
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
      let sfp: number
      if (pa != null || eta != null) {
        if (e.sfp_w_per_l_s != null) { miss(`${p}.sfp_w_per_l_s`, 'state the SFP or the fan\'s pressure and efficiency, not both'); continue }
        if (pa == null || !(pa > 0)) { miss(`${p}.fan.pressure_pa`, 'required with the efficiency: the fans\' total pressure (Pa, above 0)'); continue }
        if (eta == null || !(eta > 0 && eta <= 1)) { miss(`${p}.fan.total_efficiency`, 'required with the pressure: fan × motor × drive efficiency (above 0, at most 1)'); continue }
        sfp = sfpFromPressure(pa, eta)
      } else {
        const s = e.sfp_w_per_l_s
        const sp = `${p}.sfp_w_per_l_s`
        if (s == null || !Number.isFinite(s)) { miss(sp, 'required: the fans\' specific fan power (W per l/s)'); continue }
        if (!(s >= 0)) { miss(sp, 'must be ≥ 0'); continue }
        sfp = s
      }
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
        const share = demandShare(e, p, occ, v.flow_m3s, H)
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
      const power = pa != null ? `SFP = Δp/η = ${pa} Pa ÷ ${eta} = ${sfp.toFixed(2)} W per l/s (CIBSE Guide B2 / BS EN 16798-3)` : `SFP ${sfp} W per l/s, stated`
      const flowWords = flow === 'constant' ? 'constant volume' : flow === 'demand_co2' ? 'flow on demand from a steady-state CO₂ balance of the people present (EN 16798-1 Annex B), counting only the fans\' air (air leakage also dilutes the CO₂ and is not counted, so the flow is on the high side; Brief 134 referee)' : 'flow on demand following the people present'
      const curveWords = flow === 'constant' ? CONSTANT_LABEL : curve ? PART_LOAD[curve].label(sf) : PROPORTIONAL_LABEL
      fans.push({
        id: v.id, zone_id: doc.zones[zi].id, sfp_w_per_l_s: sfp, sfp_from: pa != null ? 'pressure' : 'stated', pressure_pa: pa, total_efficiency: eta,
        sfp_category: sfpCategory(sfp), design_flow_l_s: v.flow_m3s * 1000, design_w: watts, flow, part_load: demand ? curve : null, static_fraction: curve === 'affinity' ? sf : null,
        hours_run: hours, mean_flow_share: hours > 0 ? shareSum / hours : 0,
        method: `${power}; ${flowWords}; ${curveWords}. Fan heat into the air not counted.`,
      })
      lines.push({ zone_id: doc.zones[zi].id, entry_id: v.id, kwh, w })
    }
  })
  return { fans, lines }
}
