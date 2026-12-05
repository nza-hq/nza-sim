#!/usr/bin/env python3
"""
Brief 130 referee (b): an air-to-water heat pump on a rated-point table, in EnergyPlus.

120_plant_referee.py's model (the cooled room's west and east rooms on hot-water radiators, 108's rating, a 50 C loop),
with the loop's source, DistrictHeating:Water, replaced by HeatPump:PlantLoop:EIR:Heating (AirSource, outdoor air node,
Load control, minimum PLR 0, defrost None) given the spec's table (130_curve_spec.json):
- reference point A7/W50: Q_ref = output there, COP_ref = COP there;
- CAPFT(flow, outdoor) = output / Q_ref and EIRFT(flow, outdoor) = COP_ref / COP, Table:Lookup on a 1 K grid (flow 30-60 C,
  outdoor -30-40 C), sampled from the table's bilinear interpolation held at its edges (the engine's reading; the table's
  nodes lie on the grid, so EnergyPlus's linear interpolation between grid points reproduces it);
- EIRFPLR(PLR) = 1 / (BS EN 14825 water part-load factor): Cd + (1 - Cd) * rmin / PLR below rmin, 1 above, as a
  Table:Lookup on a geometric PLR grid (ratio 1.01) from 0.001 to rmin.
EnergyPlus's power is Q_load / COP_ref * EIRFT * EIRFPLR (Engineering Reference 16.6.3.7, eq 16.500, cycling ratio 1
with minimum PLR 0), which is Q_load / (COP * part-load factor): the engine's.

Reported per case: annual heat and electricity of the heat pump, short steps (output at 99.9 % of available capacity),
each room's annual heating and unmet hours, hourly heat and electricity sums (W·h per hour), and per timestep the heat,
electricity, PLR, source inlet and load outlet temperatures to a steps file (not committed) for the isolated check.
Usage: python3 -I validation/energyplus/130_curve_referee.py --energyplus <path> [--runs <dir>]
Writes docs/audit/130/02_energyplus.json and <runs>/<case>/steps.json. Nothing touches data/ or a database.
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


HWR = load("hotwater", "108_hotwater_referee.py")
C = HWR.C
SPEC = json.loads((HERE / "130_curve_spec.json").read_text())
OUT = REPO / "docs/audit/130/02_energyplus.json"
TOL = 0.5
FLOWS = list(range(30, 61))
SOURCES = list(range(-30, 41))


def locate(v, x):
    n = len(v)
    if x <= v[0]:
        return 0, 0.0
    if x >= v[-1]:
        return n - 2, 1.0
    i = 0
    while x > v[i + 1]:
        i += 1
    return i, (x - v[i]) / (v[i + 1] - v[i])


def table(case: dict):
    """The spec's table scaled, as (output W, COP) at (source, flow): bilinear, held at the edges."""
    pts = SPEC["table"]
    xs = sorted({p["source_c"] for p in pts}); ys = sorted({p["flow_c"] for p in pts})
    by = {(p["source_c"], p["flow_c"]): p for p in pts}
    k = case["capacity_scale"]

    def at(s, f, key):
        i, a = locate(xs, s); j, b = locate(ys, f)
        g = lambda ii, jj: by[(xs[ii], ys[jj])][key]
        v0 = g(i, j) * (1 - b) + g(i, j + 1) * b
        v1 = g(i + 1, j) * (1 - b) + g(i + 1, j + 1) * b
        return v0 * (1 - a) + v1 * a
    return (lambda s, f: at(s, f, "capacity_kw") * 1000 * k), (lambda s, f: at(s, f, "cop"))


def model(case: dict) -> dict:
    for k in ("flow_c", "return_c", "rated_room_c", "exponent_n", "radiant_fraction"):
        if SPEC[k] != HWR.HW[k]:
            raise SystemExit(f"spec {k} differs from 108_hotwater_spec.json, whose rating method this uses")
    ep, _ = HWR.model(SPEC["radiators"])
    cap, cop = table(case)
    f0 = SPEC["flow_c"]
    qref, copref = cap(7, f0), cop(7, f0)
    del ep["DistrictHeating:Water"]
    hp = "HeatPump:PlantLoop:EIR:Heating"
    ep["OutdoorAir:Node"] = {"hp_oa_in": {}}
    ep[hp] = {"hp": {
        "load_side_inlet_node_name": "hw_src_in", "load_side_outlet_node_name": "hw_src_out", "condenser_type": "AirSource",
        "source_side_inlet_node_name": "hp_oa_in", "source_side_outlet_node_name": "hp_oa_out",
        "load_side_reference_flow_rate": ep["PlantLoop"]["hw_loop"]["maximum_loop_flow_rate"], "source_side_reference_flow_rate": 1.0,
        "reference_capacity": qref, "reference_coefficient_of_performance": copref,
        "capacity_modifier_function_of_temperature_curve_name": "hp_capft",
        "electric_input_to_output_ratio_modifier_function_of_temperature_curve_name": "hp_eirft",
        "electric_input_to_output_ratio_modifier_function_of_part_load_ratio_curve_name": "hp_eirfplr",
        "control_type": "Load", "flow_mode": "ConstantFlow", "minimum_part_load_ratio": 0.0, "heat_pump_defrost_control": "None",
        "minimum_source_inlet_temperature": -100.0, "maximum_source_inlet_temperature": 100.0}}
    for b in ep["Branch"].values():
        for c in b["components"]:
            if c["component_object_type"] == "DistrictHeating:Water":
                c["component_object_type"], c["component_name"] = hp, "hp"
    ep["PlantEquipmentList"]["hw_equipment"]["equipment"] = [{"equipment_object_type": hp, "equipment_name": "hp"}]
    tv = "Table:IndependentVariable"
    ep[tv] = {
        "iv_flow": {"interpolation_method": "Linear", "extrapolation_method": "Constant", "minimum_value": FLOWS[0], "maximum_value": FLOWS[-1], "unit_type": "Temperature", "values": [{"value": float(v)} for v in FLOWS]},
        "iv_src": {"interpolation_method": "Linear", "extrapolation_method": "Constant", "minimum_value": SOURCES[0], "maximum_value": SOURCES[-1], "unit_type": "Temperature", "values": [{"value": float(v)} for v in SOURCES]},
    }
    rmin, cd = SPEC["min_modulation_ratio"], SPEC["cd"]
    plr = [0.001]
    while plr[-1] * 1.01 < rmin:
        plr.append(plr[-1] * 1.01)
    plr += [rmin, 1.0]
    ep[tv]["iv_plr"] = {"interpolation_method": "Linear", "extrapolation_method": "Constant", "minimum_value": 0.0, "maximum_value": 1.0, "unit_type": "Dimensionless", "values": [{"value": v} for v in plr]}
    ep["Table:IndependentVariableList"] = {"ivl_ft": {"independent_variables": [{"independent_variable_name": "iv_flow"}, {"independent_variable_name": "iv_src"}]},
                                           "ivl_plr": {"independent_variables": [{"independent_variable_name": "iv_plr"}]}}
    # The last variable varies fastest (Input Output Reference 1.59.1.1.8).
    ep["Table:Lookup"] = {
        "hp_capft": {"independent_variable_list_name": "ivl_ft", "normalization_method": "None", "values": [{"output_value": cap(s, f) / qref} for f in FLOWS for s in SOURCES]},
        "hp_eirft": {"independent_variable_list_name": "ivl_ft", "normalization_method": "None", "values": [{"output_value": copref / cop(s, f)} for f in FLOWS for s in SOURCES]},
        "hp_eirfplr": {"independent_variable_list_name": "ivl_plr", "normalization_method": "None", "values": [{"output_value": (cd + (1 - cd) * rmin / x) if x < rmin else 1.0} for x in plr]},
    }
    for i, v in enumerate(("Heat Pump Load Side Heat Transfer Rate", "Heat Pump Electricity Rate", "Heat Pump Part Load Ratio",
                           "Heat Pump Source Side Inlet Temperature", "Heat Pump Load Side Outlet Temperature", "Heat Pump Cycling Ratio")):
        ep["Output:Variable"][f"hp{i}"] = {"key_value": "hp", "variable_name": v, "reporting_frequency": "Timestep"}
    return ep, qref, copref


def run(energyplus: str, ep: dict, epw: Path, d: Path) -> tuple[dict, dict]:
    d.mkdir(parents=True, exist_ok=True)
    (d / "in.epJSON").write_text(json.dumps(ep, indent=1))
    p = subprocess.run([energyplus, "-w", str(epw), "-d", str(d), str(d / "in.epJSON")], capture_output=True, text=True)
    err = (d / "eplusout.err").read_text(errors="replace")
    if p.returncode != 0 or re.findall(r"\*\* Severe  \*\*", err):
        raise SystemExit(f"EnergyPlus failed in {d}\n{err[-4000:]}")
    con = sqlite3.connect(d / "eplusout.sql")

    def series(name, key):
        return [v for (v,) in con.execute("""select r.Value from ReportData r join ReportDataDictionary d using (ReportDataDictionaryIndex)
            join Time t using (TimeIndex) where d.Name = ? and upper(d.KeyValue) = upper(?) and d.ReportingFrequency = 'Zone Timestep'
            and t.EnvironmentPeriodIndex = (select max(EnvironmentPeriodIndex) from EnvironmentPeriods) order by t.TimeIndex""", (name, key))]
    # Only the timestep reports: the cooled room also reports zone air hourly, and mixing the two misaligns every hour.
    q = series("Heat Pump Load Side Heat Transfer Rate", "hp")
    e = series("Heat Pump Electricity Rate", "hp")
    plr = series("Heat Pump Part Load Ratio", "hp")
    tsrc = series("Heat Pump Source Side Inlet Temperature", "hp")
    tout = series("Heat Pump Load Side Outlet Temperature", "hp")
    cyc = series("Heat Pump Cycling Ratio", "hp")
    rooms = list(SPEC["radiators"])
    if any(len(x) != len(q) for x in (e, plr, tsrc, tout, cyc)):
        raise SystemExit("heat pump series of different lengths")
    heat = {z: series("Baseboard Total Heating Energy", f"{z}_bb") for z in rooms}
    tz = {z: series("Zone Mean Air Temperature", z) for z in rooms}
    n = len(q) // 8760
    if n * 8760 != len(q):
        raise SystemExit(f"{len(q)} heat pump steps is not a whole number of steps per hour")
    hourly = lambda a: [sum(a[i * n:(i + 1) * n]) / n for i in range(8760)]
    out = {"warnings": len(re.findall(r"\*\* Warning \*\*", err)), "steps_per_hour": n,
           "heat_pump": {"heat_mwh": sum(q) / n / 1e6, "electricity_mwh": sum(e) / n / 1e6, "peak_w": max(q), "max_plr": max(plr), "max_cycling_ratio_below_1": max((c for c in cyc if c < 1), default=None),
                         "steps_plr_at_1": sum(1 for x in plr if x >= 0.999), "short_hours": sum(1 for x in plr if x >= 0.999) / n},
           "rooms": {}, "hourly": {"heat_w": [round(v, 3) for v in hourly(q)], "electricity_w": [round(v, 3) for v in hourly(e)]}}
    for z in rooms:
        if len(tz[z]) != len(q):
            raise SystemExit(f"{z}: zone air has {len(tz[z])} steps, the heat pump {len(q)}")
        th = hourly(tz[z])
        out["rooms"][z] = {"heat_mwh": sum(heat[z]) / 3.6e9, "unmet_hours": sum(1 for t in th if t < 20.0 - TOL), "min_c": min(th)}
    steps = {"steps_per_hour": n, "heat_w": q, "electricity_w": e, "plr": plr, "source_c": tsrc, "outlet_c": tout}
    con.close()
    return out, steps


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--energyplus", required=True)
    ap.add_argument("--runs", default=None)
    a = ap.parse_args()
    B = C.B
    if hashlib.sha256(B.MOS.read_bytes()).hexdigest() != B.MOS_SHA:
        raise SystemExit("Denver .mos sha mismatch")
    runs = Path(a.runs or tempfile.mkdtemp(prefix="130_curve_"))
    runs.mkdir(parents=True, exist_ok=True)
    epw = runs / "Denver_725650_from_mos.epw"
    B.mos_to_epw(B.MOS, epw)
    sha = lambda f: hashlib.sha256((HERE / f).read_bytes()).hexdigest()
    res = {"source": "validation/energyplus/130_curve_referee.py", "spec_sha256": sha("130_curve_spec.json"), "cooled_room_spec_sha256": sha("104_cooled_room_spec.json"),
           "weather_mos_sha256": B.MOS_SHA, "runs": {}}
    for name, case in SPEC["cases"].items():
        ep, qref, copref = model(case)
        r, steps = run(a.energyplus, ep, epw, runs / name)
        r["reference"] = {"capacity_w": qref, "cop": copref}
        (runs / name / "steps.json").write_text(json.dumps(steps))
        r["steps_file_sha256"] = hashlib.sha256((runs / name / "steps.json").read_bytes()).hexdigest()
        res["runs"][name] = r
        print(name, json.dumps({k: v for k, v in r.items() if k != "hourly"}))
    res["energyplus_version"] = subprocess.run([a.energyplus, "--version"], capture_output=True, text=True).stdout.strip()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(res) + "\n")


if __name__ == "__main__":
    main()
