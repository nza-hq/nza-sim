/**
 * Brief 137: the daylight referee room (validation/energyplus/137_daylight_spec.json) as a model document, built from
 * the same inputs as the EnergyPlus model (137_daylight_referee.py). One room, one window wall facing `orientation`,
 * lighting at the spec's W/m² on its hours, a lighting system with the named control. Constructions are the Brief 104
 * cooled room's (only the lighting is compared; the heat balance is not part of this referee).
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ModelDocument } from '../../schema/model'
import { cooledRoomDocument, SPEC as CR } from './cooledRoom'

const repo = (p: string) => fileURLToPath(new URL(`../../../../../${p}`, import.meta.url))
export const DL_SPEC_PATH = repo('validation/energyplus/137_daylight_spec.json')
export const DL_SPEC = JSON.parse(fs.readFileSync(DL_SPEC_PATH, 'utf8'))
export const CHICAGO_EPW = repo(DL_SPEC.weather.file)

/** Lighting hours: weekdays 08:00–18:00 (hour index 8 to 17), weekends off. */
export const LIT = { weekday: Array.from({ length: 24 }, (_, h) => (h >= 8 && h < 18 ? 1 : 0)), saturday: Array(24).fill(0), sunday: Array(24).fill(0) }

export function daylightBoxDocument(orientation: 'south' | 'north', control: string | null, opts: { fo?: number; noDaylight?: boolean } = {}) {
  const S = DL_SPEC
  const { lib } = cooledRoomDocument()
  const Wd = S.room.width_m, D = S.room.depth_m, Hh = S.room.height_m
  const glass = S.window.width_m * (S.window.head_m - S.window.sill_m)
  const az: number = S.orientations[orientation]
  const back = (az + 180) % 360
  const outside = (id: string, kind: string, area: number, azd: number | null, tilt: number, key: string, x: Record<string, unknown> = {}) => ({
    id, kind, zone_a: 'room', zone_b: 'outside', facade: null, area_m2: area, azimuth_deg: azd, tilt_deg: tilt, construction_ref: { key },
    g_value: null, openings: [] as any[], solar_absorptance: CR.solar_absorptance, thermal_emissivity: CR.thermal_emissivity, frame_fraction: null,
    inside_solar_absorptance: CR.inside_solar_absorptance, inside_solar_absorptance_b: null, faces_up: null, ...x,
  })
  const surfaces: any[] = [
    outside('front', 'wall', Wd * Hh - glass, az, 90, 'wall'),
    outside('back', 'wall', Wd * Hh, back, 90, 'wall'),
    outside('side_a', 'wall', D * Hh, (az + 90) % 360, 90, 'wall'),
    outside('side_b', 'wall', D * Hh, (az + 270) % 360, 90, 'wall'),
    outside('roof', 'roof', Wd * D, null, 0, 'roof'),
    outside('floor', 'floor', Wd * D, null, 180, 'floor', { solar_absorptance: 0 }),
    outside('window', 'glazing', glass, az, 90, 'window', { solar_absorptance: null, frame_fraction: 0, inside_solar_absorptance: null, g_value: S.window.shgc }),
  ]
  const c = control ? S.controls[control] : null
  const group: any = { id: 'lights', service: 'lighting', label: 'Lights', zones: ['room'], enabled: true, share_pct: 100, source: 'electricity', efficiency_metric: null }
  if (c) group.daylight_control = { kind: c.kind, setpoint: { lux: S.setpoint_lux }, min_power_fraction: c.min_power_fraction ?? null, min_light_fraction: c.min_light_fraction ?? null, steps: c.steps ?? null }
  if (opts.fo != null) group.occupancy_factor_fo = opts.fo
  const zone: any = {
    id: 'room', name: 'room', floor: 0, storeys: 1, polygon: [[0, 0], [Wd, 0], [Wd, D], [0, D]], area_m2: Wd * D, height_m: Hh, use_type: 'test', rooms: null,
    profile_refs: { occupancy: null, lighting: ['light'], equipment: [], auxiliary: [] },
    setpoints: { heat_c: 20, cool_c: 26, setback_c: null, hours_ref: null, control_strategy: 'active_setpoint' },
    ventilation: [], infiltration_q50: null, infiltration_ach: 0.5, internal_heat_capacity_j_per_k_m2: 0, emitters: [],
    surfaces: surfaces.map((s) => s.id),
  }
  if (!opts.noDaylight) zone.daylight = {
    window_surface_ids: ['window'], depth_m: D, sill_m: S.window.sill_m, head_m: S.window.head_m, working_plane_m: S.working_plane_m,
    obstruction_deg: S.obstruction_deg, reflectance: { floor: S.reflectance.floor, walls: S.reflectance.walls, ceiling: S.reflectance.ceiling },
    ground_reflectance: S.reflectance.ground, visible_transmittance: { stated: S.window.vt }, maintenance_factor: S.maintenance_factor,
    reference_points: S.reference_points,
  }
  const doc = ModelDocument.parse({
    schema_version: '2.12',
    building: {
      id: `daylight-${orientation}`, name: `Daylight box ${orientation}`, decoded_building_key: null,
      site: { lat: 41.98, lon: -87.92, name: 'Chicago O\'Hare', exposure: null, ground: { method: 'annual_mean_outdoor' }, terrain: null },
      orientation_deg: 0, reported_floor_area_m2: null, thermal_bridging: { mode: 'absent', multiplier: null, alpha_pct: null },
      thermal_mass: { mode: null, category: null }, opening_defaults: {},
      air: { method: 'today', exponent: null, single_sided_turbulence: null },
    },
    zones: [zone],
    surfaces,
    system_groups: [group,
      { id: 'heat', service: 'heating', zones: ['room'], enabled: true, share_pct: 100, source: 'gas', efficiency_metric: 0.9 },
      { id: 'cool', service: 'cooling', zones: ['room'], enabled: true, share_pct: 100, source: 'electricity', efficiency_metric: 3 }],
    profiles: [{ id: 'light', kind: 'lighting', schedule: LIT, relationship_to_occupancy: 'independent', area_share: 1, gain_fraction: 1, radiant_fraction: 0.37, magnitude: { value: S.lighting_w_per_m2, unit: 'w_per_m2' } }],
    controls: [],
    services: { heating: { setpoint_mode: 'follow_comfort', setpoint_c: null }, cooling: { setpoint_mode: 'follow_comfort', setpoint_c: null }, dhw: { storage_setpoint_c: null, tap_outlet_temp_c: null, cold_supply_temp_c: null, load_shape: null, circulation_pump_w: null } },
    weather_ref: { kind: 'epw', station_id: '725300', file_name: 'USA_IL_Chicago-OHare.Intl.AP.725300_TMY3.epw', file_hash: S.weather.sha256 },
    library_refs: [],
  })
  return { doc, lib }
}
