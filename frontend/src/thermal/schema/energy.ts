/**
 * Brief 131: the building's carbon factors, tariffs and solar PV arrays (`ModelDocument.energy`, optional; no schema
 * version bump: a document without it is today's document and gives today's numbers).
 *
 * Nothing is filled in. Every factor and price is stated with the source it came from (`source`, free text, required);
 * "Use defaults" in the editor fills only from named sources and writes that name here. The engine (thermal/engine/
 * carbon.ts, pv.ts, accounts.ts) refuses, by path, anything it needs that is not stated.
 */
import { z } from 'zod'

const finite = z.number().finite()
const nonNeg = finite.nonnegative()
const id = z.string().min(1)

/** The systems engine's fuels (thermal/engine/systems.ts FUELS), in the same order. */
export const ENERGY_FUELS = ['electricity', 'gas', 'oil', 'biomass', 'district_heating', 'district_cooling'] as const
export type EnergyFuel = (typeof ENERGY_FUELS)[number]

const perFuel = <T extends z.ZodTypeAny>(t: T) =>
  z.object({ electricity: t.optional(), gas: t.optional(), oil: t.optional(), biomass: t.optional(), district_heating: t.optional(), district_cooling: t.optional() }).strict()

/**
 * Carbon: kgCO2e per kWh delivered, per fuel. `electricity_monthly_kg_per_kwh`: twelve monthly grid factors, January
 * first, used instead of the annual electricity factor. `export_kg_per_kwh`: the credit for each kWh of PV exported
 * (0 for none); required only when PV exports.
 */
export const CarbonInputs = z
  .object({
    source: z.string().min(1),
    kg_per_kwh: perFuel(nonNeg),
    electricity_monthly_kg_per_kwh: z.array(nonNeg).length(12).nullable().optional(),
    export_kg_per_kwh: nonNeg.nullable().optional(),
  })
  .strict()
export type CarbonInputs = z.infer<typeof CarbonInputs>

/** A fuel's tariff: unit rate, pence per kWh (null only for electricity on time-of-use bands), and standing charge, pence a day. */
export const Tariff = z.object({ unit_p_per_kwh: nonNeg.nullable(), standing_p_per_day: nonNeg }).strict()
/** A time-of-use band: clock hours from `from_hour` (0–23) up to `to_hour` (1–24), every day. The bands cover 24 hours once. */
export const TouBand = z.object({ from_hour: z.number().int().min(0).max(23), to_hour: z.number().int().min(1).max(24), unit_p_per_kwh: nonNeg }).strict()

export const CostInputs = z
  .object({
    source: z.string().min(1),
    tariffs: perFuel(Tariff),
    electricity_tou: z.array(TouBand).nullable().optional(),
    /** Pence per kWh paid for PV exported (0 for none); required only when PV exports. */
    export_p_per_kwh: nonNeg.nullable().optional(),
  })
  .strict()
export type CostInputs = z.infer<typeof CostInputs>

/** PVWatts v5's module types (γ and cover) and fixed mountings (installed NOCT), Dobos 2014 Table 2 and §8. */
export const PV_MODULE_TYPES = ['standard', 'premium', 'thin_film'] as const
export const PV_MOUNTINGS = ['open_rack', 'roof_mount'] as const

/**
 * One PV array. Size: `dc_kwp` (DC nameplate at STC), or `area_m2` × `module_efficiency` (× 1 kW/m² at STC); one or the
 * other. `azimuth_deg` from true north, clockwise (180 south), not turned with the building; `tilt_deg` from horizontal.
 */
export const PvArray = z
  .object({
    id,
    label: z.string().optional(),
    dc_kwp: finite.positive().nullable().optional(),
    area_m2: finite.positive().nullable().optional(),
    module_efficiency: finite.positive().max(1).nullable().optional(),
    tilt_deg: finite.min(0).max(90),
    azimuth_deg: finite.min(0).max(360),
    module_type: z.enum(PV_MODULE_TYPES),
    mounting: z.enum(PV_MOUNTINGS),
    system_losses_pct: finite.min(0).max(99),
    inverter_efficiency_pct: finite.min(90).max(99.5),
    dc_ac_ratio: finite.positive(),
    /** The named source, when "Use defaults" filled the losses, inverter and ratio. */
    default_from: z.string().min(1).nullable().optional(),
  })
  .strict()
export type PvArray = z.infer<typeof PvArray>

export const PvInputs = z.object({ arrays: z.array(PvArray) }).strict()
export type PvInputs = z.infer<typeof PvInputs>

export const EnergyInputs = z
  .object({
    carbon: CarbonInputs.nullable().optional(),
    cost: CostInputs.nullable().optional(),
    pv: PvInputs.nullable().optional(),
  })
  .strict()
export type EnergyInputs = z.infer<typeof EnergyInputs>
