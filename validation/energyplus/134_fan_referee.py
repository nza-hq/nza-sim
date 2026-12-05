#!/usr/bin/env python3
"""
Brief 134 (b): fans that follow the airflow, in EnergyPlus, against the hourly run.

Brief 104's cooled room at Denver (104_cooled_room.py model, 'base': EnergyPlus's own convection), with
134_fan_spec.json's people, ventilation and fans (the spec and its gates were committed before either program ran):

  west   the heat. Ideal loads with outdoor air from DesignSpecification:OutdoorAir: Flow/Person with Demand Controlled
         Ventilation Type None (constant) or OccupancySchedule (EnergyPlus's own people count), or Flow/Zone at the least
         share with CO2Setpoint (EnergyPlus's own zone CO2 balance, ZoneAirContaminantBalance and a
         ZoneControl:ContaminantController). People: SHF 0, 12 W, CO2 3.82e-7 m3/s per W.
  east   the fan. A ZoneHVAC:OutdoorAirUnit whose only fan is the case's Fan:SystemModel (TotalEfficiencyAndPressure,
         600 Pa, 0.6, Continuous, the case's curve) or Fan:VariableVolume (the quartic); its Outdoor Air Schedule the
         hourly flow share (fan hours x max(least share, people present)), worked out here from the spec. One electric
         heating coil that is never available (the unit needs a component). Ideal loads heat the room as before.

Outdoor-air volumes in EnergyPlus are the run's x r (spec 'about_density'), r from EnergyPlus's own standard density.
Usage: python3 -I validation/energyplus/134_fan_referee.py --energyplus <path> [--runs <dir>]
Writes docs/audit/134/energyplus.json. Nothing touches data/ or a database.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import re
import sqlite3
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]


def load(name: str, file: str):
    s = importlib.util.spec_from_file_location(name, HERE / file)
    m = importlib.util.module_from_spec(s)
    s.loader.exec_module(m)  # type: ignore[union-attr]
    return m


C = load("cooled", "104_cooled_room.py")
B = C.B
SPEC_FILE = HERE / "134_fan_spec.json"
SPEC = json.loads(SPEC_FILE.read_text())
OUT = REPO / "docs/audit/134/energyplus.json"
MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
ELEVATION = 1650.0
CP_DRY = 1004.84  # PsyCpAirFnW(0)
RUN_RHO_C = 1188.0  # the run's 0.33 Wh/m3K


def std_rho() -> float:
    """EnergyPlus's StdRhoAir: PsyRhoAirFnPbTdbW(StdBaroPress(elevation), 20 C, W 1e-5)."""
    pb = 101.325 * (1 - 2.25577e-05 * ELEVATION) ** 5.2559 * 1000
    return pb / (287.0 * (20 + 273.15) * (1 + 1.6077687 * 1e-5))


R = RUN_RHO_C / (std_rho() * CP_DRY)


def hourly(day_types: dict) -> list[float]:
    """8760 values, 1 January a Monday (as the run's calendar and the 104 RunPeriod)."""
    out = []
    dow = 0  # Monday
    for n in MONTH_DAYS:
        for _ in range(n):
            key = "weekday" if dow < 5 else "saturday" if dow == 5 else "sunday"
            out += day_types[key]
            dow = (dow + 1) % 7
    return out


def compact(name: str, day_types: dict) -> dict:
    data = [{"field": "Through: 12/31"}]
    for label, key in (("Weekdays", "weekday"), ("Saturday", "saturday"), ("Sunday AllOtherDays", "sunday")):
        data.append({"field": f"For: {label}"})
        for h, v in enumerate(day_types[key]):
            data += [{"field": f"Until: {h + 1:02d}:00"}, {"field": float(v)}]
    return {"schedule_type_limits_name": "Any", "data": data}


def people(n: int) -> list:
    return [n]


def model(west: str, east: str, csv: Path) -> dict:
    ep = C.model(frozenset())
    if west == "dcv_co2_noinf":
        # Diagnosis, added after the first run (docs/audit/134/referee.md): the CO2 case with the west room's
        # infiltration removed, to test whether EnergyPlus's CO2 balance counts the infiltration air as dilution.
        del ep["ZoneInfiltration:DesignFlowRate"]["west_inf"]
        west = "dcv_co2"
    occ = SPEC["occupancy"]
    area = 4.0 * C.SPEC["depth_m"]
    n_people = occ["people_per_m2"] * area
    q = SPEC["ventilation"]["flow_l_s_per_person"] / 1000 * n_people  # the run's design flow, m3/s
    ep.setdefault("Schedule:Compact", {})["presence"] = compact("presence", occ)
    ep["Schedule:Constant"].update({
        "activity": {"schedule_type_limits_name": "Any", "hourly_value": 12.0},
        "zero": {"schedule_type_limits_name": "Any", "hourly_value": 0.0},
        "co2_out": {"schedule_type_limits_name": "Any", "hourly_value": 400.0},
        "co2_sp": {"schedule_type_limits_name": "Any", "hourly_value": 1000.0},
        "low_ctl": {"schedule_type_limits_name": "Any", "hourly_value": -60.0},
        "high_ctl": {"schedule_type_limits_name": "Any", "hourly_value": 100.0},
    })
    # ── West: ideal loads' outdoor air ────────────────────────────────────────────────────────────────────────────
    ep["People"] = {"west_people": {"zone_or_zonelist_or_space_or_spacelist_name": "west", "number_of_people_schedule_name": "presence",
                    "number_of_people_calculation_method": "People", "number_of_people": n_people, "fraction_radiant": 0.3,
                    "sensible_heat_fraction": 0.0, "activity_level_schedule_name": "activity", "carbon_dioxide_generation_rate": 3.82e-7}}
    wc = SPEC["west_heat_cases"][west]
    if west == "dcv_co2":
        dsoa = {"outdoor_air_method": "Flow/Zone", "outdoor_air_flow_per_zone": wc["demand_min_fraction"] * q * R}
        dcv = "CO2Setpoint"
        ep["ZoneAirContaminantBalance"] = {"ZoneAirContaminantBalance 1": {"carbon_dioxide_concentration": "Yes", "outdoor_carbon_dioxide_schedule_name": "co2_out"}}
        ep["ZoneControl:ContaminantController"] = {"west_co2": {"zone_name": "west", "carbon_dioxide_control_availability_schedule_name": "one",
                                                               "carbon_dioxide_setpoint_schedule_name": "co2_sp"}}
    else:
        dsoa = {"outdoor_air_method": "Flow/Person", "outdoor_air_flow_per_person": SPEC["ventilation"]["flow_l_s_per_person"] / 1000 * R}
        dcv = "OccupancySchedule" if west == "dcv_occupancy" else "None"
    ep["DesignSpecification:OutdoorAir"] = {"west_oa": dsoa}
    ep["OutdoorAir:Node"] = {"west_oa_in": {}, "east_oa_in": {}}
    ep["ZoneHVAC:IdealLoadsAirSystem"]["west_ideal"].update({
        "zone_exhaust_air_node_name": "west_exhaust", "design_specification_outdoor_air_object_name": "west_oa",
        "outdoor_air_inlet_node_name": "west_oa_in", "demand_controlled_ventilation_type": dcv,
        "outdoor_air_economizer_type": "NoEconomizer", "heat_recovery_type": "None"})
    ep["ZoneHVAC:EquipmentConnections"]["west_conn"]["zone_air_exhaust_node_or_nodelist_name"] = "west_exhaust"
    # ── East: the fan bench ─────────────────────────────────────────────────────────────────────────────────────
    ef = SPEC["east_fan"]
    case = ef["cases"][east]
    pres = hourly(occ)
    on = hourly(ef["fan_hours"])
    if case["runs"] == "continuous":
        share = [1.0] * 8760
    else:
        m = ef["demand_min_fraction"]
        share = [o * min(1.0, max(m, p)) for o, p in zip(on, pres)]
    csv.write_text("share\n" + "\n".join(f"{v:.10f}" for v in share) + "\n")
    ep["Schedule:File"] = {"east_share": {"schedule_type_limits_name": "Any", "file_name": str(csv), "column_number": 1,
                                          "rows_to_skip_at_top": 1, "number_of_hours_of_data": 8760, "column_separator": "Comma",
                                          "interpolate_to_timestep": "No"}}
    curves = {
        "constant_volume": ("Curve:Linear", [0, 1]), "proportional": ("Curve:Linear", [0, 1]),
        "cube": ("Curve:Cubic", [0, 0, 0, 1]), "affinity_s25": ("Curve:Cubic", [0, 0.25, 0, 0.75]),
        "energyplus_vav": ("Curve:Quartic", [0.0407598940, 0.08804497, -0.072926120, 0.9437398230, 0]),
        "ashrae_90_1": ("Curve:Cubic", [0.0013, 0.1470, 0.9506, -0.0998]),
    }
    fan_type = "Fan:VariableVolume" if east == "fan_variable_volume" else "Fan:SystemModel"
    if fan_type == "Fan:SystemModel":
        kind, cs = curves[east]
        names = ["coefficient1_constant", "coefficient2_x", "coefficient3_x_2", "coefficient4_x_3", "coefficient5_x_4"]
        ep[kind] = {"fan_curve": {**{names[i]: c for i, c in enumerate(cs)}, "minimum_value_of_x": 0.0, "maximum_value_of_x": 1.0}}
        ep["Fan:SystemModel"] = {"east_fan": {
            "air_inlet_node_name": "east_oa_in", "air_outlet_node_name": "east_fan_out", "design_maximum_air_flow_rate": q,
            "speed_control_method": "Continuous", "electric_power_minimum_flow_rate_fraction": 0.0, "design_pressure_rise": ef["pressure_pa"],
            "motor_efficiency": 1.0, "motor_in_air_stream_fraction": 0.0, "design_electric_power_consumption": "Autosize",
            "design_power_sizing_method": "TotalEfficiencyAndPressure", "fan_total_efficiency": ef["total_efficiency"],
            "electric_power_function_of_flow_fraction_curve_name": "fan_curve"}}
    else:
        c = curves["energyplus_vav"][1]
        ep["Fan:VariableVolume"] = {"east_fan": {
            "fan_total_efficiency": ef["total_efficiency"], "pressure_rise": ef["pressure_pa"], "maximum_flow_rate": q,
            "fan_power_minimum_flow_rate_input_method": "Fraction", "fan_power_minimum_flow_fraction": 0.0,
            "motor_efficiency": 1.0, "motor_in_airstream_fraction": 0.0,
            **{f"fan_power_coefficient_{i + 1}": c[i] for i in range(5)},
            "air_inlet_node_name": "east_oa_in", "air_outlet_node_name": "east_fan_out"}}
    ep["Coil:Heating:Electric"] = {"east_coil": {"availability_schedule_name": "zero", "efficiency": 1.0, "nominal_capacity": 0.0,
                                                 "air_inlet_node_name": "east_fan_out", "air_outlet_node_name": "east_oau_out"}}
    ep["ZoneHVAC:OutdoorAirUnit:EquipmentList"] = {"east_oau_list": {"component_1_object_type": "Coil:Heating:Electric", "component_1_name": "east_coil"}}
    ep["ZoneHVAC:OutdoorAirUnit"] = {"east_oau": {
        "zone_name": "east", "outdoor_air_flow_rate": q, "outdoor_air_schedule_name": "east_share", "supply_fan_name": "east_fan",
        "supply_fan_placement": "BlowThrough", "unit_control_type": "NeutralControl",
        "high_air_control_temperature_schedule_name": "high_ctl", "low_air_control_temperature_schedule_name": "low_ctl",
        "outdoor_air_node_name": "east_oa_in", "airoutlet_node_name": "east_oau_out", "supply_fanoutlet_node_name": "east_fan_out",
        "outdoor_air_unit_list_name": "east_oau_list"}}
    ep["ZoneHVAC:EquipmentList"]["east_eq"]["equipment"].insert(0, {
        "zone_equipment_object_type": "ZoneHVAC:OutdoorAirUnit", "zone_equipment_name": "east_oau",
        "zone_equipment_cooling_sequence": 1, "zone_equipment_heating_or_no_load_sequence": 1})
    ep["ZoneHVAC:EquipmentList"]["east_eq"]["equipment"][1].update({"zone_equipment_cooling_sequence": 2, "zone_equipment_heating_or_no_load_sequence": 2})
    ep["NodeList"] = {"east_inlets": {"nodes": [{"node_name": "east_supply"}, {"node_name": "east_oau_out"}]}}
    ep["ZoneHVAC:EquipmentConnections"]["east_conn"]["zone_air_inlet_node_or_nodelist_name"] = "east_inlets"
    ov = ep["Output:Variable"]
    for i, (name, key) in enumerate((
        ("Zone Ideal Loads Supply Air Sensible Heating Energy", "*"), ("Zone Ideal Loads Outdoor Air Standard Density Volume Flow Rate", "*"),
        ("Fan Electricity Rate", "*"), ("Fan Air Mass Flow Rate", "*"), ("Zone Air CO2 Concentration", "*"))):
        ov[f"b134_{i}"] = {"key_value": key, "variable_name": name, "reporting_frequency": "Hourly"}
    return ep


def run(energyplus: str, ep: dict, epw: Path, d: Path) -> dict:
    d.mkdir(parents=True, exist_ok=True)
    (d / "in.epJSON").write_text(json.dumps(ep, indent=1))
    p = subprocess.run([energyplus, "-w", str(epw), "-d", str(d), str(d / "in.epJSON")], capture_output=True, text=True)
    err = (d / "eplusout.err").read_text(errors="replace")
    sev = len(re.findall(r"\*\* Severe  \*\*", err))
    if p.returncode != 0 or sev:
        raise SystemExit(f"EnergyPlus failed in {d}\n{err[-4000:]}")
    con = sqlite3.connect(d / "eplusout.sql")

    def series(name, key):
        return [v for (v,) in con.execute("""select r.Value from ReportData r join ReportDataDictionary d using (ReportDataDictionaryIndex)
            join Time t using (TimeIndex) where d.Name = ? and upper(d.KeyValue) = upper(?) and t.EnvironmentPeriodIndex =
            (select max(EnvironmentPeriodIndex) from EnvironmentPeriods) order by t.TimeIndex""", (name, key))]
    rho = std_rho()
    oa = series("Zone Ideal Loads Outdoor Air Standard Density Volume Flow Rate", "west_ideal")
    fan = series("Fan Electricity Rate", "east_fan")
    out = {
        "warnings": len(re.findall(r"\*\* Warning \*\*", err)),
        "west_heating_kwh": sum(series("Zone Ideal Loads Supply Air Sensible Heating Energy", "west_ideal")) / 3.6e6,
        "east_heating_kwh": sum(series("Zone Ideal Loads Supply Air Sensible Heating Energy", "east_ideal")) / 3.6e6,
        # the outdoor air's W/K each hour at EnergyPlus's standard density x c_p (dry)
        "west_oa_w_per_k": [round(v * rho * CP_DRY, 6) for v in oa],
        "west_co2_ppm_max": max(series("Zone Air CO2 Concentration", "west") or [0]),
        "fan_w": [round(v, 6) for v in fan],
        "fan_kwh": sum(fan) / 1000,
        "fan_design_w": None,
    }
    m = re.search(r"Design Electric Power Consumption \[W\], *([0-9.Ee+-]+)", (d / "eplusout.eio").read_text(errors="replace"))
    out["fan_design_w"] = float(m.group(1)) if m else None
    con.close()
    return out


RUNS = [("constant", "constant_volume")] + [("dcv_occupancy", c) for c in ("proportional", "cube", "affinity_s25", "energyplus_vav", "ashrae_90_1", "fan_variable_volume")] + [("dcv_co2", "proportional"), ("dcv_co2_noinf", "proportional")]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--energyplus", required=True)
    ap.add_argument("--runs", default=None)
    a = ap.parse_args()
    if hashlib.sha256(B.MOS.read_bytes()).hexdigest() != B.MOS_SHA:
        raise SystemExit("Denver .mos sha mismatch")
    runs = Path(a.runs or tempfile.mkdtemp(prefix="134_fans_"))
    runs.mkdir(parents=True, exist_ok=True)
    epw = runs / "Denver_725650_from_mos.epw"
    B.mos_to_epw(B.MOS, epw)
    res = {"source": "validation/energyplus/134_fan_referee.py", "spec": "validation/energyplus/134_fan_spec.json",
           "spec_sha256": hashlib.sha256(SPEC_FILE.read_bytes()).hexdigest(), "weather_mos_sha256": B.MOS_SHA,
           "std_rho_kg_m3": std_rho(), "r": R, "runs": {}}
    for west, east in RUNS:
        name = f"{west}__{east}"
        d = runs / name
        d.mkdir(parents=True, exist_ok=True)
        r = run(a.energyplus, model(west, east, d / "share.csv"), epw, d)
        res["runs"][name] = r
        print(name, json.dumps({k: (round(v, 3) if isinstance(v, float) else v) for k, v in r.items() if not isinstance(v, list)}))
    res["energyplus_version"] = subprocess.run([a.energyplus, "--version"], capture_output=True, text=True).stdout.strip()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(res) + "\n")


if __name__ == "__main__":
    main()
