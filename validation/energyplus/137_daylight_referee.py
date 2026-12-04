#!/usr/bin/env python3
"""
Brief 137 (b): daylight-linked lighting in EnergyPlus, against thermal/engine/daylight.ts.

The room of 137_daylight_spec.json: 6 x 6 x 3 m, one window wall (glass only, WindowMaterial:SimpleGlazingSystem with
the spec's U, SHGC and VT) at y = 0, facing south (Building north axis 0) or north (north axis 180). Every other surface
is adiabatic; inside visible absorptance is 1 - the spec's reflectance on each face (floor, walls, ceiling).
Site:GroundReflectance is the spec's ground reflectance every month. Lights at the spec's W/m² on weekdays 08:00-18:00
(1 January a Monday, no holidays, no daylight saving). Daylighting:Controls, SplitFlux, two reference points on the
centre line at the working plane with the spec's fractions and setpoint, one run per control in the spec plus one
without daylighting (the undimmed lighting). No HVAC: the lighting does not depend on temperatures.

Reported per orientation and control: annual Zone Lights Electricity Energy (kWh); and for the spec's hourly days the
hourly Daylighting Lighting Power Multiplier, the two reference points' illuminance, and the site's exterior horizontal
sky and beam normal illuminance (EnergyPlus's own, from irradiance by Perez's efficacy).
Usage: python3 -I validation/energyplus/137_daylight_referee.py --energyplus <path> [--runs <dir>]
Writes docs/audit/137/energyplus.json. Nothing touches data/ or a database.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
SPEC_FILE = HERE / "137_daylight_spec.json"
SPEC = json.loads(SPEC_FILE.read_text())
OUT = REPO / "docs/audit/137/energyplus.json"
MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
CUM = [sum(MONTH_DAYS[:i]) for i in range(12)]


def model(north_axis: float, control: dict | None) -> dict:
    S = SPEC
    W, D, H = S["room"]["width_m"], S["room"]["depth_m"], S["room"]["height_m"]
    win = S["window"]
    x0 = (W - win["width_m"]) / 2
    r = S["reflectance"]
    ep: dict = {
        "Version": {"Version 1": {"version_identifier": "25.2"}},
        "SimulationControl": {"SimulationControl 1": {"do_zone_sizing_calculation": "No", "do_system_sizing_calculation": "No", "do_plant_sizing_calculation": "No", "run_simulation_for_sizing_periods": "No", "run_simulation_for_weather_file_run_periods": "Yes"}},
        "Building": {"Daylight box": {"north_axis": north_axis, "terrain": "Suburbs", "loads_convergence_tolerance_value": 0.04, "temperature_convergence_tolerance_value": 0.4, "solar_distribution": "FullExterior", "maximum_number_of_warmup_days": 25, "minimum_number_of_warmup_days": 6}},
        "Timestep": {"Timestep 1": {"number_of_timesteps_per_hour": 4}},
        "GlobalGeometryRules": {"GlobalGeometryRules 1": {"starting_vertex_position": "UpperLeftCorner", "vertex_entry_direction": "Counterclockwise", "coordinate_system": "Relative", "daylighting_reference_point_coordinate_system": "Relative"}},
        "RunPeriod": {"Year": {"begin_month": 1, "begin_day_of_month": 1, "end_month": 12, "end_day_of_month": 31, "day_of_week_for_start_day": "Monday", "use_weather_file_holidays_and_special_days": "No", "use_weather_file_daylight_saving_period": "No", "apply_weekend_holiday_rule": "No", "use_weather_file_rain_indicators": "Yes", "use_weather_file_snow_indicators": "Yes"}},
        "Site:GroundReflectance": {"Ground": {f"{m.lower()}_ground_reflectance": r["ground"] for m in ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]}},
        "ScheduleTypeLimits": {"Fraction": {"lower_limit_value": 0, "upper_limit_value": 1, "numeric_type": "Continuous"}},
        "Schedule:Compact": {"Lit": {"schedule_type_limits_name": "Fraction", "data": [
            {"field": "Through: 12/31"}, {"field": "For: Weekdays"}, {"field": "Until: 08:00"}, {"field": 0}, {"field": "Until: 18:00"}, {"field": 1}, {"field": "Until: 24:00"}, {"field": 0},
            {"field": "For: AllOtherDays"}, {"field": "Until: 24:00"}, {"field": 0}]}},
        "Material": {
            f"M_{k}": {"roughness": "MediumSmooth", "thickness": 0.1, "conductivity": 0.5, "density": 1000, "specific_heat": 1000, "thermal_absorptance": 0.9, "solar_absorptance": 0.6, "visible_absorptance": round(1 - r[k], 6)}
            for k in ["floor", "walls", "ceiling"]
        },
        "WindowMaterial:SimpleGlazingSystem": {"Glass": {"u_factor": win["u"], "solar_heat_gain_coefficient": win["shgc"], "visible_transmittance": win["vt"]}},
        "Construction": {"C_floor": {"outside_layer": "M_floor"}, "C_walls": {"outside_layer": "M_walls"}, "C_ceiling": {"outside_layer": "M_ceiling"}, "C_window": {"outside_layer": "Glass"}},
        "Zone": {"Room": {"direction_of_relative_north": 0, "x_origin": 0, "y_origin": 0, "z_origin": 0, "multiplier": 1}},
        "Lights": {"Lights": {"zone_or_zonelist_or_space_or_spacelist_name": "Room", "schedule_name": "Lit", "design_level_calculation_method": "Watts/Area", "watts_per_floor_area": S["lighting_w_per_m2"], "return_air_fraction": 0, "fraction_radiant": 0.37, "fraction_visible": 0.18, "fraction_replaceable": 1}},
        "Output:SQLite": {"Output:SQLite 1": {"option_type": "Simple"}},
        "Output:Variable": {},
    }
    P = lambda *v: [{"vertex_x_coordinate": a, "vertex_y_coordinate": b, "vertex_z_coordinate": c} for a, b, c in v]
    def surf(name, typ, cons, bc, verts):
        return {name: {"surface_type": typ, "construction_name": cons, "zone_name": "Room", "outside_boundary_condition": bc, "sun_exposure": "SunExposed" if bc == "Outdoors" else "NoSun", "wind_exposure": "WindExposed" if bc == "Outdoors" else "NoWind", "view_factor_to_ground": "Autocalculate", "vertices": verts}}
    bs: dict = {}
    bs |= surf("Front", "Wall", "C_walls", "Outdoors", P((0, 0, H), (0, 0, 0), (W, 0, 0), (W, 0, H)))
    bs |= surf("Back", "Wall", "C_walls", "Adiabatic", P((W, D, H), (W, D, 0), (0, D, 0), (0, D, H)))
    bs |= surf("Left", "Wall", "C_walls", "Adiabatic", P((0, D, H), (0, D, 0), (0, 0, 0), (0, 0, H)))
    bs |= surf("Right", "Wall", "C_walls", "Adiabatic", P((W, 0, H), (W, 0, 0), (W, D, 0), (W, D, H)))
    bs |= surf("Ceiling", "Roof", "C_ceiling", "Adiabatic", P((0, D, H), (0, 0, H), (W, 0, H), (W, D, H)))
    bs |= surf("Floor", "Floor", "C_floor", "Adiabatic", P((0, 0, 0), (0, D, 0), (W, D, 0), (W, 0, 0)))
    ep["BuildingSurface:Detailed"] = bs
    ep["FenestrationSurface:Detailed"] = {"Window": {"surface_type": "Window", "construction_name": "C_window", "building_surface_name": "Front", "view_factor_to_ground": "Autocalculate", "multiplier": 1, "number_of_vertices": 4,
        "vertex_1_x_coordinate": x0, "vertex_1_y_coordinate": 0, "vertex_1_z_coordinate": win["head_m"],
        "vertex_2_x_coordinate": x0, "vertex_2_y_coordinate": 0, "vertex_2_z_coordinate": win["sill_m"],
        "vertex_3_x_coordinate": x0 + win["width_m"], "vertex_3_y_coordinate": 0, "vertex_3_z_coordinate": win["sill_m"],
        "vertex_4_x_coordinate": x0 + win["width_m"], "vertex_4_y_coordinate": 0, "vertex_4_z_coordinate": win["head_m"]}}
    outs = ["Zone Lights Electricity Energy", "Site Exterior Horizontal Sky Illuminance", "Site Exterior Beam Normal Illuminance"]
    if control is not None:
        ep["Daylighting:ReferencePoint"] = {f"RP{i + 1}": {"zone_or_space_name": "Room", "x_coordinate_of_reference_point": W / 2, "y_coordinate_of_reference_point": p["depth_m"], "z_coordinate_of_reference_point": S["working_plane_m"]} for i, p in enumerate(S["reference_points"])}
        kind = {"continuous": "Continuous", "continuous_off": "ContinuousOff", "stepped": "Stepped", "on_off": "Stepped"}[control["kind"]]
        dc = {"zone_or_space_name": "Room", "daylighting_method": "SplitFlux", "lighting_control_type": kind,
              "minimum_input_power_fraction_for_continuous_or_continuousoff_dimming_control": control.get("min_power_fraction", 0.3),
              "minimum_light_output_fraction_for_continuous_or_continuousoff_dimming_control": control.get("min_light_fraction", 0.2),
              "number_of_stepped_control_steps": control.get("steps", 1), "probability_lighting_will_be_reset_when_needed_in_manual_stepped_control": 1.0,
              "glare_calculation_daylighting_reference_point_name": "RP1", "maximum_allowable_discomfort_glare_index": 22,
              "control_data": [{"daylighting_reference_point_name": f"RP{i + 1}", "fraction_of_lights_controlled_by_reference_point": p["fraction"], "illuminance_setpoint_at_reference_point": S["setpoint_lux"]} for i, p in enumerate(S["reference_points"])]}
        ep["Daylighting:Controls"] = {"Daylight": dc}
        outs += ["Daylighting Lighting Power Multiplier", "Daylighting Reference Point 1 Illuminance", "Daylighting Reference Point 2 Illuminance"]
    ep["Output:Variable"] = {f"Out{i}": {"key_value": "*", "variable_name": v, "reporting_frequency": "Hourly"} for i, v in enumerate(outs)}
    return ep


def run(energyplus: str, ep: dict, epw: Path, d: Path) -> dict:
    d.mkdir(parents=True, exist_ok=True)
    (d / "in.epJSON").write_text(json.dumps(ep, indent=1))
    p = subprocess.run([energyplus, "-w", str(epw), "-d", str(d), str(d / "in.epJSON")], capture_output=True, text=True)
    err = (d / "eplusout.err").read_text(errors="replace") if (d / "eplusout.err").exists() else ""
    if p.returncode != 0 or "Severe" in err and "0 Severe Errors" not in err:
        raise SystemExit(f"EnergyPlus failed in {d}:\n{err[-3000:]}\n{p.stdout[-2000:]}")
    con = sqlite3.connect(d / "eplusout.sql")
    def series(name: str) -> list[float]:
        return [v for (v,) in con.execute("""select r.Value from ReportData r join ReportDataDictionary d using (ReportDataDictionaryIndex)
            join Time t using (TimeIndex) where d.Name = ? and t.EnvironmentPeriodIndex = (select max(EnvironmentPeriodIndex) from Time) order by r.TimeIndex""", (name,))]
    out = {k: series(k) for k in ["Zone Lights Electricity Energy", "Daylighting Lighting Power Multiplier", "Daylighting Reference Point 1 Illuminance", "Daylighting Reference Point 2 Illuminance", "Site Exterior Horizontal Sky Illuminance", "Site Exterior Beam Normal Illuminance"]}
    out["severe"] = err.count("** Severe  **")
    out["warnings"] = err.count("** Warning **")
    return out


def main() -> None:
    a = argparse.ArgumentParser()
    a.add_argument("--energyplus", required=True)
    a.add_argument("--runs", default=None)
    args = a.parse_args()
    epw = REPO / SPEC["weather"]["file"]
    assert hashlib.sha256(epw.read_bytes()).hexdigest() == SPEC["weather"]["sha256"], "weather file hash"
    root = Path(args.runs) if args.runs else Path(tempfile.mkdtemp(prefix="137_daylight_"))
    res: dict = {"spec_sha256": hashlib.sha256(SPEC_FILE.read_bytes()).hexdigest(),
                 "energyplus_version": subprocess.run([args.energyplus, "--version"], capture_output=True, text=True).stdout.strip(), "runs": {}}
    days = [CUM[int(md[:2]) - 1] + int(md[3:]) - 1 for md in SPEC["hourly_days"]]
    for orient, az in SPEC["orientations"].items():
        north_axis = 0.0 if az == 180 else 180.0
        for name, control in [("none", None), *SPEC["controls"].items()]:
            o = run(args.energyplus, model(north_axis, control), epw, root / f"{orient}_{name}")
            lights = o["Zone Lights Electricity Energy"]
            assert len(lights) == 8760, len(lights)
            entry: dict = {"lights_kwh": sum(lights) / 3.6e6, "severe": o["severe"], "warnings": o["warnings"]}
            if control is not None:
                entry["hourly"] = {md: {k: o[k][d * 24:(d + 1) * 24] for k in ["Daylighting Lighting Power Multiplier", "Daylighting Reference Point 1 Illuminance", "Daylighting Reference Point 2 Illuminance", "Site Exterior Horizontal Sky Illuminance", "Site Exterior Beam Normal Illuminance"]} for md, d in zip(SPEC["hourly_days"], days)}
                if name == "continuous":
                    entry["annual_sky_illuminance_klxh"] = sum(o["Site Exterior Horizontal Sky Illuminance"]) / 1000
                    entry["annual_beam_normal_illuminance_klxh"] = sum(o["Site Exterior Beam Normal Illuminance"]) / 1000
            res["runs"][f"{orient}_{name}"] = entry
            print(orient, name, round(entry["lights_kwh"], 1))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(res, indent=1) + "\n")


if __name__ == "__main__":
    main()
