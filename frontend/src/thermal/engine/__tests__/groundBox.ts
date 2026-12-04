/**
 * Brief 133: the ground referee box as a model document. One room W × D × 3 m on the ground, held at 20 °C (heating and
 * cooling setpoints both 20). `walls: 'near_adiabatic'` gives the walls and roof 2 m of insulation and no sun, so the
 * floor is almost the room's only path (the ISO 13370 consistency and Kiva cases); 'ordinary' gives them a plain U
 * (Gate 3). The same inputs go to EnergyPlus (scripts/133_ground_referee.mts).
 */
import type { ConstructionBody } from '../elements'
import { ModelDocument } from '../../schema/model'

export const CONCRETE = { kind: 'Material', thickness: 0.15, conductivity: 1.4, density: 2100, specific_heat: 840 }
export const INSUL = (d: number) => ({ kind: 'Material', thickness: d, conductivity: 0.035, density: 30, specific_heat: 1400 })
export const SCREED = { kind: 'Material', thickness: 0.05, conductivity: 1.15, density: 2000, specific_heat: 840 }

export interface GroundBoxOptions {
  W: number; D: number
  /** Floor insulation thickness, m (0: uninsulated slab, concrete and screed only). */
  insulation_m: number
  walls: 'near_adiabatic' | 'ordinary'
  ground: Record<string, unknown>
}

export function groundBox(o: GroundBoxOptions) {
  const { W, D } = o
  const H = 3
  const floorLayers = o.insulation_m > 0 ? [CONCRETE, INSUL(o.insulation_m), SCREED] : [CONCRETE, SCREED]
  const wallLayers = o.walls === 'near_adiabatic'
    ? [INSUL(2.0), { kind: 'Material', thickness: 0.3, conductivity: 0.8, density: 1800, specific_heat: 840 }]
    : [{ kind: 'Material', thickness: 0.1, conductivity: 0.77, density: 1700, specific_heat: 800 }, INSUL(0.06), { kind: 'Material', thickness: 0.1, conductivity: 0.5, density: 1400, specific_heat: 1000 }]
  const roofLayers = o.walls === 'near_adiabatic' ? [INSUL(2.0), CONCRETE] : [INSUL(0.12), CONCRETE]
  const lib: Record<string, ConstructionBody> = { wall: { layers: wallLayers as any }, roof: { layers: roofLayers as any }, floor: { layers: floorLayers as any } }
  const sun = o.walls === 'near_adiabatic' ? 0 : 0.6
  const surf = (id: string, kind: string, zone_b: string, area: number, az: number | null, tilt: number, key: string) => ({
    id, kind, zone_a: 'room', zone_b, facade: null, area_m2: area, azimuth_deg: az, tilt_deg: tilt, construction_ref: { key },
    g_value: null, openings: [] as any[], solar_absorptance: zone_b === 'outside' ? sun : null, thermal_emissivity: zone_b === 'outside' ? 0.9 : null,
    frame_fraction: null, inside_solar_absorptance: 0.6, inside_solar_absorptance_b: null, faces_up: null,
  })
  const surfaces = [
    surf('south', 'wall', 'outside', W * H, 180, 90, 'wall'), surf('north', 'wall', 'outside', W * H, 0, 90, 'wall'),
    surf('east', 'wall', 'outside', D * H, 90, 90, 'wall'), surf('west', 'wall', 'outside', D * H, 270, 90, 'wall'),
    surf('roof', 'roof', 'outside', W * D, null, 0, 'roof'), surf('slab', 'ground', 'ground', W * D, null, 180, 'floor'),
  ]
  const doc = ModelDocument.parse({
    schema_version: '2.12',
    building: {
      id: 'ground-box', name: 'Ground box', decoded_building_key: null,
      site: { lat: null, lon: null, name: null, exposure: null, ground: o.ground },
      orientation_deg: 0, reported_floor_area_m2: null, thermal_bridging: { mode: 'absent', multiplier: null, alpha_pct: null },
      thermal_mass: { mode: null, category: null }, opening_defaults: {}, air: { method: 'today', exponent: null, single_sided_turbulence: null },
    },
    zones: [{
      id: 'room', name: 'room', floor: 0, storeys: 1, polygon: [[0, 0], [W, 0], [W, D], [0, D]], area_m2: W * D, height_m: H, use_type: 'test', rooms: null,
      profile_refs: { occupancy: null, lighting: [], equipment: [], auxiliary: [] },
      setpoints: { heat_c: 20, cool_c: 20, setback_c: null, hours_ref: null, control_strategy: 'active_setpoint' },
      ventilation: [], infiltration_q50: null, infiltration_ach: o.walls === 'near_adiabatic' ? 0 : 0.5, internal_heat_capacity_j_per_k_m2: 0, emitters: [],
      surfaces: surfaces.map((s) => s.id),
    }],
    surfaces, system_groups: [], profiles: [], controls: [],
    services: { heating: { setpoint_mode: 'follow_comfort', setpoint_c: null }, cooling: { setpoint_mode: 'follow_comfort', setpoint_c: null }, dhw: { storage_setpoint_c: null, tap_outlet_temp_c: null, cold_supply_temp_c: null, load_shape: null, circulation_pump_w: null } },
    weather_ref: { kind: 'epw', station_id: '', file_name: 'any.epw', file_hash: '0'.repeat(64) },
    library_refs: [],
  })
  return { doc, lib }
}
