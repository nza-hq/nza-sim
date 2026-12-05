/**
 * Brief 131: the editor's carbon factors, tariffs and PV arrays (Systems, "Carbon, cost, PV"), as typed, and their
 * document form (`ModelDocument.energy`, schema/energy.ts). Nothing is filled in: an empty box stays empty; a PV array or
 * tariff with a figure missing is left out of the document with a note naming what it needs, and the run then refuses
 * whatever it lacks by path. The "Use defaults" fills come only from the named sources below, and write that name.
 */
import { ENERGY_FUELS, EnergyInputs, type EnergyFuel } from '../../thermal/schema/energy'
import { PVWATTS_DEFAULTS } from '../../thermal/engine/pv'
// @ts-expect-error untyped JS from today's app (Brief 68: the engine's single-point carbon factors)
import { CARBON_FACTORS_CURRENT } from '../../data/carbonFactors.js'
// @ts-expect-error untyped JS from today's app (Brief 89: the canonical read path for year grid factors, Rule 11)
import { readElectricityFactor, readGasFactor } from '../../utils/carbonReads.js'

export interface PlanPvArray {
  id: string
  name: string
  dc_kwp: number | null
  tilt_deg: number | null
  azimuth_deg: number | null
  module_type: 'standard' | 'premium' | 'thin_film'
  mounting: 'open_rack' | 'roof_mount'
  system_losses_pct: number | null
  inverter_efficiency_pct: number | null
  dc_ac_ratio: number | null
  default_from: string | null
}
export interface PlanTariff { unit_p_per_kwh: number | null; standing_p_per_day: number | null }
export interface PlanEnergy {
  carbon?: { source: string; kg_per_kwh: Partial<Record<EnergyFuel, number | null>>; export_kg_per_kwh: number | null } | null
  cost?: { source: string; tariffs: Partial<Record<EnergyFuel, PlanTariff>>; electricity_tou: { from_hour: number; to_hour: number; unit_p_per_kwh: number }[] | null; export_p_per_kwh: number | null } | null
  pv?: PlanPvArray[]
}

export const FUEL_NAMES: Record<EnergyFuel, string> = { electricity: 'Electricity', gas: 'Gas', oil: 'Oil', biomass: 'Biomass', district_heating: 'District heat', district_cooling: 'District cooling' }

/**
 * Today's tool's single-point factors (data/carbonFactors.js, Brief 68), electricity and gas only, with exactly what they
 * include (review M1): electricity 0.207 is DESNZ 2024's UK grid generation factor (Scope 2), without transmission and
 * distribution losses (0.0183) or well-to-tank; gas 0.183 is natural gas combustion on gross CV, without well-to-tank.
 * Oil, biomass, district heat and cooling are left empty: their values in that file could not be checked against a
 * reachable publication (biomass 0.039 looks unlike DESNZ's bioenergy figures), so a building using them is refused
 * until a factor is typed with its source.
 */
export function carbonFromToday(): { source: string; kg_per_kwh: Partial<Record<EnergyFuel, number>> } {
  const f = CARBON_FACTORS_CURRENT as Record<string, number>
  return {
    source: "Today's tool, data/carbonFactors.js, stated as UK DESNZ GHG conversion factors 2024: electricity = UK grid generation only (Scope 2; excludes T&D losses and well-to-tank); gas = natural gas combustion, gross CV (excludes well-to-tank). Other fuels not filled (not verified)",
    kg_per_kwh: { electricity: f.electricity, gas: f.gas },
  }
}
/** The UK grid trajectory for a year (data/ukGridCarbonTrajectory.js through utils/carbonReads.js): electricity and gas only. */
export function carbonForYear(year: number): { source: string; kg_per_kwh: Partial<Record<EnergyFuel, number>> } {
  return {
    source: `UK grid trajectory for ${year}, data/ukGridCarbonTrajectory.js via utils/carbonReads.js (DESNZ Green Book supplementary guidance 2024 and National Grid ESO Future Energy Scenarios; a projection)`,
    kg_per_kwh: { electricity: readElectricityFactor(year) as number, gas: readGasFactor(year) as number },
  }
}
export function pvDefaults(): Pick<PlanPvArray, 'system_losses_pct' | 'inverter_efficiency_pct' | 'dc_ac_ratio' | 'default_from'> {
  return { system_losses_pct: PVWATTS_DEFAULTS.system_losses_pct, inverter_efficiency_pct: PVWATTS_DEFAULTS.inverter_efficiency_pct, dc_ac_ratio: PVWATTS_DEFAULTS.dc_ac_ratio, default_from: PVWATTS_DEFAULTS.source }
}

/** The document's `energy` from what is typed, and notes for what is left out. Undefined: nothing typed. */
export function energyToDocument(e: PlanEnergy | undefined, notes: string[]): EnergyInputs | undefined {
  if (!e) return undefined
  const out: EnergyInputs = {}
  if (e.carbon) {
    if (!e.carbon.source.trim()) notes.push('Carbon factors: needs the source they come from (Systems, Carbon, cost, PV)')
    else {
      const kg: Partial<Record<EnergyFuel, number>> = {}
      for (const f of ENERGY_FUELS) { const v = e.carbon.kg_per_kwh[f]; if (v != null) kg[f] = v }
      out.carbon = { source: e.carbon.source.trim(), kg_per_kwh: kg, export_kg_per_kwh: e.carbon.export_kg_per_kwh }
    }
  }
  if (e.cost) {
    if (!e.cost.source.trim()) notes.push('Tariffs: needs the source they come from (Systems, Carbon, cost, PV)')
    else {
      const tariffs: Partial<Record<EnergyFuel, { unit_p_per_kwh: number | null; standing_p_per_day: number }>> = {}
      for (const f of ENERGY_FUELS) {
        const t = e.cost.tariffs[f]
        if (!t || (t.unit_p_per_kwh == null && t.standing_p_per_day == null)) continue
        if (t.standing_p_per_day == null) { notes.push(`${FUEL_NAMES[f]} tariff: needs its standing charge (0 if none)`); continue }
        tariffs[f] = { unit_p_per_kwh: t.unit_p_per_kwh, standing_p_per_day: t.standing_p_per_day }
      }
      out.cost = { source: e.cost.source.trim(), tariffs, electricity_tou: e.cost.electricity_tou?.length ? e.cost.electricity_tou : null, export_p_per_kwh: e.cost.export_p_per_kwh }
    }
  }
  const arrays = (e.pv ?? []).flatMap((a) => {
    const need = [a.dc_kwp == null ? 'its kWp' : '', a.tilt_deg == null ? 'its tilt' : '', a.azimuth_deg == null ? 'which way it faces' : '', a.system_losses_pct == null ? 'its system losses' : '', a.inverter_efficiency_pct == null ? 'its inverter efficiency' : '', a.dc_ac_ratio == null ? 'its DC/AC ratio' : ''].filter(Boolean)
    if (need.length) { notes.push(`PV ${a.name}: needs ${need.join(', ')} (Systems, Carbon, cost, PV)`); return [] }
    return [{ id: a.id, label: a.name, dc_kwp: a.dc_kwp, tilt_deg: a.tilt_deg!, azimuth_deg: a.azimuth_deg!, module_type: a.module_type, mounting: a.mounting, system_losses_pct: a.system_losses_pct!, inverter_efficiency_pct: a.inverter_efficiency_pct!, dc_ac_ratio: a.dc_ac_ratio!, default_from: a.default_from }]
  })
  if (arrays.length) out.pv = { arrays }
  if (out.carbon == null && out.cost == null && out.pv == null) return undefined
  const r = EnergyInputs.safeParse(out)
  if (!r.success) { notes.push(`Carbon, cost, PV: ${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`); return undefined }
  return r.data
}
