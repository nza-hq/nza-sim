# Brief 134: fans that follow the airflow, refereed

Spec and gates: `validation/energyplus/134_fan_spec.json`, committed (c429704) before either program ran. Hand calculation: `frontend/src/thermal/engine/__tests__/fans.test.ts`. EnergyPlus 25.2.0: `validation/energyplus/134_fan_referee.py` → [`energyplus.json`](energyplus.json); run side `frontend/src/thermal/engine/__tests__/fanReferee.test.ts` → [`engine.json`](engine.json). The engine's CO₂ balance was changed after the first EnergyPlus run, to fix the cause found (below, "Follow-up"); the gates and the EnergyPlus model were not changed.

## (a) Hand calculation (exact, 1e-9): pass

Curves at f = 0.25 / 0.5 / 0.75 / 1, from the published formula:

| | 0.25 | 0.5 | 0.75 | 1 |
|---|---|---|---|---|
| Cube law (affinity, s = 0) | 0.015625 | 0.125 | 0.421875 | 1 |
| Affinity, static setpoint s = 0.25 | 0.07421875 | 0.21875 | 0.50390625 | 1 |
| EnergyPlus VAV quartic (Fan:VariableVolume example) | 0.0729591887 | 0.1845183269 | 0.4639129168 | 0.999618567 |
| ASHRAE 90.1 G3.1.3.15 | 0.095903125 | 0.299975 | 0.604159375 | 0.9991 |

SFP = Δp/η: 600 Pa / 0.6 = 1.000 W per l/s (SFP3, EN 13779 Table 8); 450 / 0.5 = 0.900. CO₂: 3 people × 0.0052 l/s ÷ 600 ppm = 26 l/s (0.8667 of 30 l/s), 13 l/s at half presence; least share holds when empty.

Annual, 30 W design on demand, 5 h at 0.5 and 5 h at 1.0 presence on 261 weekdays: proportional (as before) 58.725 kWh; cube 44.04375; affinity s 0.25 47.7140625; EnergyPlus quartic 46.3589594; ASHRAE 50.85878625. All matched by the engine to 1e-6 kWh. From pressure (600 Pa, 0.6) gives the same as SFP 1 stated. Hourly: 3.75 W at half presence on the cube law, 30 W at full.

## (b) EnergyPlus 25.2: Brief 104's cooled room at Denver

### East room: fan electricity (ZoneHVAC:OutdoorAirUnit, its only fan)

Fan:SystemModel (TotalEfficiencyAndPressure 600 Pa, 0.6; Continuous; the case's curve) or Fan:VariableVolume. Its outdoor-air schedule is the hourly share worked out in the script from the spec (fan hours 07–19 weekdays × max(0.3, people present)), so this checks the design power, the curve and the hours, not EnergyPlus's own DCV (the west room does that). EnergyPlus sized the fan at 30.0 W, the engine at 30.0 W.

| Case | EnergyPlus kWh | Engine kWh | Annual | Worst hour, % of design | Gate (1 %, 2 %) |
|---|---|---|---|---|---|
| Constant volume | 262.800 | 262.800 | 0.000 % | 0.000 | pass |
| On demand, proportional (as before) | 63.423 | 63.423 | 0.000 % | 0.000 | pass |
| Cube law | 44.467 | 44.467 | 0.000 % | 0.000 | pass |
| Affinity, s = 0.25 | 49.206 | 49.206 | 0.000 % | 0.000 | pass |
| EnergyPlus quartic (Fan:SystemModel) | 47.707 | 47.707 | 0.000 % | 0.000 | pass |
| ASHRAE 90.1 G | 52.867 | 52.867 | 0.000 % | 0.000 | pass |
| EnergyPlus quartic (Fan:VariableVolume) | 47.707 | 47.707 | 0.000 % | 0.000 | pass |

EnergyPlus gives 0 W at zero flow, as the engine does. The part-load curves save 17–30 % of the fan energy against "in proportion to flow" on this schedule.

### West room: the heat (ideal loads' outdoor air, EnergyPlus's own DCV)

Outdoor air as W/K summed over the year (EnergyPlus: its standard-density flow × ρ_std 0.9867 × c_p 1004.84; its volumes were the run's × r = 1.1983, the spec's density note).

| Case | EnergyPlus W/K·h | Engine W/K·h | Diff | Gate | |
|---|---|---|---|---|---|
| Constant | 312,206 | 312,206 | 0.00 % | (reference) | |
| DCV, people present (OccupancySchedule) | 69,765 | 69,765 | 0.00 % | 1 % | pass |
| DCV, CO₂ (CO2Setpoint), first run: fans' air only | 69,454 | 88,318 | **+27.2 %** | 15 % | **fail** |
| DCV, CO₂, after the follow-up: the room's leakage counted | 69,454 | 71,240 | +2.6 % | 15 % | pass |
| DCV, CO₂, EnergyPlus room without infiltration (diagnosis, added after the first run) | 84,856 | 88,318 | +4.1 % | 15 % | pass |

Room heating saved by DCV against constant (room heating, kWh a year):

| | EnergyPlus | Engine | Diff | Gate | |
|---|---|---|---|---|---|
| People present | 2,540.6 | 2,536.6 | −0.16 % | 10 % | pass |
| CO₂, first run | 2,397.2 | 2,256.9 | −5.9 % | 20 % | pass |
| CO₂, after the follow-up | 2,397.2 | 2,375.5 | −0.9 % | 20 % | pass |

Absolute room heating, not gated (Brief 104's own gate): constant 4,880 engine / 4,720 EnergyPlus (+3.4 %); people DCV 2,343 / 2,179 (+7.5 %); CO₂ 2,623 / 2,322 at the first run (+13 %, mostly the extra air above), 2,504 / 2,322 (+7.8 %) after the follow-up.

### The CO₂ miss at the first run, recorded as found

EnergyPlus's CO₂ balance counts every outdoor air stream into the room as dilution, including its infiltration (here 0.5 ach of 64.8 m³, about 9 l/s); the engine's steady-state balance (q = N·G/ΔC) is the fans' air only. On a weekday at full presence EnergyPlus holds 1,000 ppm with 11.3 l/s of fan air (in the run's units) where the engine gives 19.1 l/s; 19.1 − 11.3 ≈ the infiltration. Removing the west room's infiltration in EnergyPlus brings the two within 4.1 %; what is left is the room's air as a CO₂ store (EnergyPlus's flow rises later in the morning and falls later in the evening). The engine's flow was therefore on the high side by about the room's infiltration.

### Follow-up (coordinator, 4 Dec): the cause fixed, the same gate

- **One balance per room.** The air the room needs, N·G/(C_set − C_out), less the air it already gets, is shared by all its entries on CO₂ demand in proportion to their design flows (the same share each). Before, two entries in one room (per person and per m²) each answered the whole need: double counted. Entries on one balance must state the same CO₂ figures (refused by path otherwise). Test: `fans.test.ts` ("one CO₂ balance per room").
- **The air the room already gets** is its air leakage and vents, from the run's own calculation (model.ts works out each zone's leakage once, before the ventilation, and uses the same values for its conductance), plus its other ventilation entries' flow while running. The run exposes it once, `ZoneResults.co2_air`; Systems (the fans) and the EnergyPlus translator pass it back, so the fans, the heat and the translator see the same flow (Rule 11).
- **Weather-driven air:** the leakage is worked out inside each step from the room's temperature, after the ventilation's conductance is set, so it is not counted (the method says so; `co2_air.leakage: 'not_counted'`). Using the previous step's leakage would need the CO₂ fans' conductance set inside the step (a new air line through network.ts and the breakdown); not done tonight, an open item.
- EnergyPlus was re-run unchanged (identical results). Against the gate set beforehand: outdoor air +2.6 % (gate 15 %), heating saving −0.9 % (gate 20 %): **pass**. The diagnosis run (EnergyPlus room without infiltration, against the balance without leakage) stays +4.1 %.

Warnings: 7–9 per run, the same in every case (partition layer order, the 12 W activity is below the comfort-reporting range, the outdoor-air unit has no exhaust fan, two psychrometric out-of-range warnings in March); no severe errors.

## Review of PR #93 (4 Dec)

- The east-room bench has one fan (a ZoneHVAC:OutdoorAirUnit supply fan), so the engine side of that check is now an extract-only (`mev`) entry with its one fan's 600 Pa at 0.6. An MVHR now needs both its fans' pressure and efficiency (review M3); the numbers here are unchanged (0.000 %, same design power 30.0 W).
- The VAV quartic's citation is the Fan:VariableVolume example in EnergyPlus's Engineering Reference (Air System Fans), review L7. Coefficients unchanged.
- Weather-driven leakage inside each step is not in the CO₂ balance: open (review M4). The CO₂ airflow result (+2.6 %) is within its gate with this left out.
