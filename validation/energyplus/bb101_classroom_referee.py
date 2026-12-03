#!/usr/bin/env python3
"""
Dec 2026 (BB101 overheating): one classroom of the teaching block as a referee room (validation/energyplus/
bb101_classroom_spec.json) in EnergyPlus AirflowNetwork, so the windows' air is EnergyPlus's own. Built by
115_air_referee.py's model() from the spec, as 115_office_referee.py builds the office, plus the zone's operative
temperature, the classroom's gain profile, heating hours with a setback, and the window control per case:
  shut                   NoVent
  temperature_in_hours   Temperature (open above 22 C when warmer than outside), available 08:00-17:00 weekdays
  temperature_any_hour   the same, available every hour
  modulation (a case flag) EnergyPlus's venting open factor by inside-outside difference (lower/upper limits, minimum)
  min_outdoor_c (a case field) the windows may not open while the outdoor dry bulb is below it: the venting availability
                schedule is the hours times (the weather file's hour at or above it), as a Schedule:File

Usage: python3 -I validation/energyplus/bb101_classroom_referee.py --energyplus <path> --epw <Gatwick IWEC> --out <json> [--runs <dir>]
Nothing touches data/ or a database.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import sqlite3
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
s_ = importlib.util.spec_from_file_location("air", HERE / "115_air_referee.py")
A = importlib.util.module_from_spec(s_)
s_.loader.exec_module(A)  # type: ignore[union-attr]
o_ = importlib.util.spec_from_file_location("office", HERE / "115_office_referee.py")
O = importlib.util.module_from_spec(o_)
o_.loader.exec_module(O)  # type: ignore[union-attr]
import os
SPEC_PATH = Path(os.environ.get("BB101_SPEC", HERE / "bb101_classroom_spec.json"))
SPEC = json.loads(SPEC_PATH.read_text())


def classroom_model(case: dict, epw: Path, d: Path) -> dict:
    A.SPEC = SPEC
    ep = A.model({"q50": SPEC["q50"], "windows": case["windows"], "modulation": case.get("modulation", False), "cool": case["cool"]}, "iso")
    w = SPEC["weather"]
    ep["Site:Location"] = {"Gatwick": {"latitude": w["lat"], "longitude": w["lon"], "time_zone": w["time_zone"], "elevation": w["elevation"]}}
    ep["ZoneAirHeatBalanceAlgorithm"] = {"ZoneAirHeatBalanceAlgorithm 1": {"algorithm": "EulerMethod"}}
    sc = ep["Schedule:Constant"]
    for k in ("heat_sp", "cool_sp", "vent_sp"):
        sc.pop(k, None)
    ep["Schedule:Compact"] = {
        "heat_sp": O.compact(SPEC["hours"], SPEC["heat_c"], SPEC["setback_c"]),
        "cool_sp": O.compact(SPEC["hours"], SPEC["cool_c"], 99.0),
        "vent_sp": O.compact(SPEC["hours"], SPEC["rule"]["open_above_c"], SPEC["rule"]["open_above_c"]),
        "hours": O.compact(SPEC["hours"], 1.0, 0.0),
        "gain": O.compact(SPEC["gain"]["schedule"], None, None),
    }
    g = SPEC["gain"]
    ep["ElectricEquipment"] = {"gain": {"zone_or_zonelist_or_space_or_spacelist_name": "room", "schedule_name": "gain",
                               "design_level_calculation_method": "Watts/Area", "watts_per_floor_area": g["w_per_m2"],
                               "fraction_latent": 0.0, "fraction_radiant": g["radiant_fraction"], "fraction_lost": 0.0}}
    ep["Output:Variable"]["v9"] = {"key_value": "*", "variable_name": "Zone Operative Temperature", "reporting_frequency": "Hourly"}
    z = ep["AirflowNetwork:MultiZone:Zone"]["room_afn"]
    keep = {k: v for k, v in z.items() if k.startswith("indoor_and_outdoor") or k == "minimum_venting_open_factor"} if case.get("modulation") else {}
    for k in list(z):
        if k != "zone_name":
            z.pop(k)
    ctl = case["control"]
    if ctl == "shut":
        z["ventilation_control_mode"] = "NoVent"
    elif ctl in ("temperature_in_hours", "temperature_any_hour"):
        z.update({"ventilation_control_mode": "Temperature", "ventilation_control_zone_temperature_setpoint_schedule_name": "vent_sp",
                  "venting_availability_schedule_name": "hours" if ctl == "temperature_in_hours" else "one", "minimum_venting_open_factor": 1.0})
        z.update(keep)
        if case.get("min_outdoor_c") is not None:
            lo = float(case["min_outdoor_c"])
            rows = [ln.split(",") for ln in epw.read_text(errors="replace").splitlines()[8:] if ln.strip()]
            vals = []
            for i, r in enumerate(rows[:8760]):
                day, hr = divmod(i, 24)
                dt = ("weekday", "weekday", "weekday", "weekday", "weekday", "saturday", "sunday")[day % 7]  # 1 Jan is a Monday (RunPeriod)
                allowed = SPEC["hours"][dt][hr] if ctl == "temperature_in_hours" else 1
                vals.append("1" if allowed and float(r[6]) >= lo else "0")
            d.mkdir(parents=True, exist_ok=True)
            (d / "avail.csv").write_text("\n".join(vals) + "\n")
            ep["Schedule:File"] = {"avail": {"file_name": str((d / "avail.csv").resolve()), "column_number": 1, "rows_to_skip_at_top": 0,
                                             "number_of_hours_of_data": 8760, "column_separator": "Comma", "interpolate_to_timestep": "No"}}
            z["venting_availability_schedule_name"] = "avail"
    else:
        raise SystemExit(f"unknown control {ctl}")
    return ep


def operative(d: Path) -> list[float]:
    con = sqlite3.connect(d / "eplusout.sql")
    v = [x for (x,) in con.execute("""select r.Value from ReportData r join ReportDataDictionary d using (ReportDataDictionaryIndex)
        join Time t using (TimeIndex) where d.Name = 'Zone Operative Temperature' and upper(d.KeyValue) = 'ROOM' and t.EnvironmentPeriodIndex =
        (select max(EnvironmentPeriodIndex) from EnvironmentPeriods) order by t.TimeIndex""")]
    con.close()
    return [round(x, 3) for x in v]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--energyplus", required=True)
    ap.add_argument("--epw", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--runs", default=None)
    a = ap.parse_args()
    epw = Path(a.epw)
    if hashlib.sha256(epw.read_bytes()).hexdigest() != SPEC["weather"]["sha256"]:
        raise SystemExit("weather sha mismatch")
    runs = Path(a.runs or tempfile.mkdtemp(prefix="bb101_"))
    res = {"source": "validation/energyplus/bb101_classroom_referee.py",
           "spec_sha256": hashlib.sha256(SPEC_PATH.read_bytes()).hexdigest(),
           "weather_sha256": SPEC["weather"]["sha256"], "cases": {}}
    for name, case in SPEC["cases"].items():
        out = A.run(a.energyplus, classroom_model(case, epw, runs / name), epw, runs / name)
        out["hourly"]["theta_op_c"] = operative(runs / name)
        res["cases"][name] = out
        h = out["hourly"]
        print(name, json.dumps({"heat_kwh": round(out["heat_kwh"], 1), "hours_open": sum(1 for x in h["open_factor"] if x > 0),
                                "max_op_c": max(h["theta_op_c"]), "warnings": out["warnings"]}))
    res["energyplus_version"] = subprocess.run([a.energyplus, "--version"], capture_output=True, text=True).stdout.strip()
    Path(a.out).write_text(json.dumps(res) + "\n")


if __name__ == "__main__":
    main()
