# Brief 130 referee report: heat pump and chiller curves

The gates were fixed in the brief (`docs/briefs/active/130_plant-curves.md`, commit 0e39ef6) and in `validation/energyplus/130_curve_spec.json` (commit 353899c) before any result. Nothing was tuned: no coefficient was changed to match. One referee bug and one engine simplification were found and fixed, and both are recorded below with the numbers before and after.

## (a) Hand calculation: the BS EN 14825 bin method

`frontend/src/thermal/engine/__tests__/plantCurves.test.ts`. The hand calculation follows the standard's own wording, written independently of `plantCurves.ts`:
- bin hours: the Average heating season, Regulation (EU) 813/2013 Annex III Table 5 (−10 to 15 °C, 4,910 h);
- part-load line: Ph = Pdesignh·(Tj − 16)/(−10 − 16);
- cycling: CR/(Cd·CR + 1 − Cd) below the minimum modulation ratio of 0.3, with Cd 0.9;
- shortfall: electric backup at COP 1.

The engine side is the curve on a synthetic year: one hour per bin hour.

**Test fixture table** (a test fixture, not a product):

| | A−7 | A2 | A7 | A12 |
|---|---|---|---|---|
| **W35** | 6.0 kW / COP 2.6 | 7.0 / 3.3 | 8.0 / 4.4 | 8.6 / 5.0 |
| **W55** | 5.2 / 1.8 | 6.2 / 2.3 | 7.2 / 2.9 | 7.8 / 3.4 |

**Seasonal results**

| Case | Hand SCOP_on / SEER_on | Engine | Diff | Gate 0.5 % |
|---|---|---|---|---|
| Table, W35, Pdesign 6.0 kW | 3.4754 | 3.4754 | 0.000 % | pass |
| Table, W55, Pdesign 6.0 kW (backup in the coldest bins) | 2.3837 | 2.3837 | 0.000 % | pass |
| Library ASHP (Ruhnau 2019), W35, 6 kW | 3.6650 | 3.6650 | 0.000 % | pass |
| Library ASHP, W55, 6 kW | 2.7246 | 2.7246 | 0.000 % | pass |
| Cooling, fixed capacity, EN 14825 reference cooling season (2,602 h), Cdc 0.25, air-cooled split fixture | 3.7111 | 3.7089 | −0.061 % | pass |

The heating cases agree exactly because the method is the same once written down. The cooling case differs by 0.06 % because EN 14825 interpolates EER between its 20/25/30/35 °C anchors, while the engine works out each bin itself.

**Hourly spot checks by hand** (gate 1e-9, all pass):
- A4.5 / W45 gives COP 3.225 and 7.1 kW.
- A7 / W35 at 1.2 kW of 8 kW (PLR 0.15, CR 0.5) gives COP 4.0 and 300 W of electricity.
- A−15 is held at A−7 (COP 2.6, 6 kW) and counted as outside the table.
- Library ASHP:
  - A2 / W35 gives 3.6545;
  - A25 / W35 is held at ΔT 15 K, giving 4.8425 (counted).
- Weather compensation (55 °C at −3 °C, 35 °C at 15 °C) gives 45 °C at 6 °C.
- A short heat pump whose water falls to 45 °C: COP 3.65 at A7, read between the W35 and W55 points.

## (b) EnergyPlus 25.2: HeatPump:PlantLoop:EIR:Heating

**Model.** `validation/energyplus/130_curve_referee.py` builds the model, and `scripts/130_referee.mts` makes the comparison. Results are in `docs/audit/130/02_energyplus.json` and `02_referee.json`.
- The building is the Brief 104/108/120 cooled room, Denver TMY3. Its west and east rooms each have a 1,100 W radiator, rated at 50/40 °C and a 20 °C room, on a 50 °C loop.
- The loop's source is the heat pump, which follows the fixture table above at two scales:
  - `ample`: ×0.6, never short;
  - `short`: ×0.3, short in Denver's cold.

**How EnergyPlus was given the same curve:**
- CAPFT = output/Q_ref and EIRFT = COP_ref/COP, each as a `Table:Lookup` on a 1 K grid sampled from the table's bilinear interpolation. The table's nodes lie on the grid.
- EIRFPLR = 1/(the EN 14825 water factor), on a geometric PLR grid.
- Minimum PLR 0 and defrost None. The rated points already include defrost, per BS EN 14511.

### Final results (after the two fixes below)

| Gate (fixed beforehand) | ample | short |
|---|---|---|
| 1. Isolated: annual electricity within 1 % | −0.108 % **pass** | −0.074 % **pass** |
| 1. Isolated: timestep COP mean abs within 2 % | 0.099 % **pass** | 0.076 % **pass** |
| 2. Seasonal COP within 2 % | 2.2968 vs 2.3029, −0.26 % **pass** | 2.4668 vs 2.4575, +0.38 % **pass** |
| 2. Annual heat pump electricity within 3 % | 1,619 vs 1,675 kWh, −3.35 % **FAIL** | 1,481 vs 1,534 kWh, −3.44 % **FAIL** |
| 2. Hourly COP mean abs within 2 % (3,481 / 3,678 hours) | 1.61 % **pass** | 2.11 % **FAIL** |
| 3. Unmet hours, ±10 % or ±10 h | — | west 363 vs 347, east 365 vs 345 (tolerance 34.7 h) **pass** |
| Heat delivered (reported) | −3.60 % | −3.08 % |
| Hours short (reported) | 0 vs 0 | 514 vs 587.75 |

**The misses, with their causes measured.**

- **Annual electricity (−3.35 % and −3.44 %).** This miss was predicted in the brief before any run. The heat the rooms take differs by −3.60 % and −3.08 %. This is the same model's known demand gap: Brief 120's `free` case was −3.6 % with a district-heat source. The electricity follows the heat. Per unit of heat, the seasonal COP agrees to 0.26 % and 0.38 %. With EnergyPlus's own heat fed in, the electricity agrees to 0.1 %. So the curve and part-load conversion agree; the heat it is given does not.
- **Hourly COP, short case (2.11 % against 2 %).** The difference was split into two parts:
  - **Hourly versus 15-minute part load: 0.34 %.** This was measured by putting EnergyPlus's heat, summed to hours, through the same curve; on its own it gives 0.34 % (0.19 % in the ample case).
  - **The rest, about 1.8 %, is the hour-by-hour heat differing between the two runs.** The cycling factor is steep at low load: the unit cycles in 1,266 to 2,413 hours. So a small difference in an hour's heat becomes a larger difference in that hour's COP.
  - The largest single-hour differences, 19 % and 26 %, are low-load hours where the two runs' heat differs most.
  - Nothing in the curve was changed to close this.

### Fixes found by the referee

1. **Referee bug, fixed in the referee.** The first extraction mixed EnergyPlus's hourly and timestep zone air reports, because the cooled room reports both. This misaligned every hour and gave unmet hours of 208 and 208. The query now reads timestep reports only and checks the lengths: 347 and 345.
2. **Engine simplification, fixed in the engine.** In the first comparison the engine read the COP at the stated 50 °C flow every hour (`02_referee_run1_design_flow.json`):

   | Short case | First run |
   |---|---|
   | Isolated electricity | +3.33 % **FAIL** |
   | Seasonal COP | −3.48 % **FAIL** |
   | Hourly COP | 3.40 % **FAIL** |

   **Cause, measured.** EnergyPlus reads its EIR at the water's actual outlet temperature (Engineering Reference eq 16.498). In the short steps that outlet fell to a median of 42.4 °C (minimum 36.8 °C). Re-running the isolated check at the outlet temperature gave −0.07 %, so this explained the whole gap.

   **Fix.** A short wet plant already lowers its flow in Engine 2 (Brief 120 P2b). The curve's COP is now read at that lowered flow (`PlantResults.flow_c_h`, `curveFuel(…, flow_h)`), and the output is still read at the stated flow, as EnergyPlus does. The brief listed this as out of scope; it is now in, and the brief says so.

**Not refereed against EnergyPlus.** The chiller curve has the hand check in (a) only, and the library curves have hand checks only.

**Reproduce:**
```
python3 -I validation/energyplus/130_curve_referee.py --energyplus <energyplus> --runs <dir>
cd frontend && npx vite-node ../scripts/130_referee.mts <dir>
```

## Backwards compatibility

`scripts/130_regression.mts` runs the three example plans through `buildDocument → simulate` with London St James's Park TMYx:
- community centre;
- extended school, with 5 capacity plants;
- clubhouse, with 4.

The output on `origin/main` (ab836e7) and on this branch is byte-identical (sha256 b369edbc…, 184,263 bytes, summary plus a hash of every hourly array). The thermal suite passes: 435 tests, 6 skipped.
