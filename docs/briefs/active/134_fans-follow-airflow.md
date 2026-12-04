# Brief 134: fans that follow the airflow

**Decision.** Linzie, 4 Dec 2026 (overnight list, second wave, item E): fan energy should follow the air the fans actually move. Today it is a stated SFP (W per l/s) × the design flow × the hours run, with no variable flow, no part-load curve and no pressure basis.

## Scope (Rule 10)

**Module.** Systems (fan electricity) and the hourly run's mechanical ventilation (its hourly flow). No envelope term changes, so Rule 14 does not apply.

**What it adds**, on each ventilation entry, all optional (no schema version bump):

1. **The fan's design power two ways.** Today's stated SFP (`sfp_w_per_l_s`, unchanged), or `fan.pressure_pa` and `fan.total_efficiency` (fan × motor × drive): SFP = Δp / η (CIBSE Guide B2 / BS EN 16798-3:2017 / EN 13779:2007, W per m³/s; ÷ 1000 for W per l/s). The result names which, and the EN 13779:2007 Table 8 SFP category (SFP1 ≤ 500 … SFP7 > 4500 W per m³/s). Both stated is refused (one design power). **An MVHR has two fans** (review M3, 4 Dec): `fan.pressure_pa` / `fan.total_efficiency` are its supply fan and `fan.extract_pressure_pa` / `fan.extract_total_efficiency` its extract fan, both required, and the two SFPs add (CIBSE Guide B2: an MVHR's SFP is the whole unit's). An extract-only fan states one; extract fields on it are listed under not modelled. The UI shows two rows, "Supply fan" and "Extract fan", and the result label says "both fans". A stated SFP on an MVHR is labelled as covering both fans.
2. **Variable flow.** Demand-controlled ventilation already exists (Brief 114, `runs: 'demand'`: the flow follows the share of people present, never below `demand_min_fraction`). New: `demand_co2` (setpoint ppm, outdoor ppm, CO₂ per person l/s): the flow is the steady-state CO₂ balance q = N·G / (C_set − C_out) (EN 16798-1:2019 Annex B; ASHRAE 62.1), N the people present that hour, held between the least share and the design flow.
3. **Part-load fan power**, `fan.part_load`, each labelled in the result:
   - not stated: power in proportion to flow (constant SFP at every flow), exactly today's;
   - `affinity`: the fan laws with the duct static-pressure setpoint held, P/P_d = f·(s + (1 − s)·f²), `fan.static_fraction` s required (0 is the cube law);
   - `energyplus_vav`: the VAV fan curve of EnergyPlus's Fan:VariableVolume example (Engineering Reference, "Air System Fans", variable volume fan), quartic 0.0407598940, 0.08804497, −0.072926120, 0.9437398230, 0;
   - `ashrae_90_1`: ASHRAE 90.1 Appendix G Table G3.1.3.15, 0.0013 + 0.1470·f + 0.9506·f² − 0.0998·f³.
   The curves are used as published (the quartic gives 0.99962 at full flow, ASHRAE 0.9991). At zero flow the fan is off (0 W), as in EnergyPlus. Constant-volume fans (continuous or on a schedule) run at design power while running, as today; a curve stated on one is listed under not modelled.
4. **The heat.** The run's ventilation conductance already follows the hourly flow share (`ventilation.ts`, Brief 114). The CO₂ share enters it the same way: ventilation.ts calls the new `fans.ts demandShare` in place of its own occupancy share (a two-line change; PR #89 also edits ventilation.ts, on other lines).
5. **Results.** `SystemsResults.fans`: per entry, its SFP and where it came from, its category, design flow and power, how the flow is set and the curve, with a method label. Its kWh is the 'fans' end-use line by entry (`readEntryKwh`, Rule 11), its hourly power that line's hourly array. Shown on Systems → ventilation, with the label.

**Not in scope.** Fan heat into the air stream (not modelled before or now; named in the result), pressure from duct design, fan selection, multi-speed fans, fan curves at the static-pressure reset (only a fixed setpoint), latent loads.

## Referee (written before either program ran)

Spec: `validation/energyplus/134_fan_spec.json` (committed with this brief, gates inside).

**(a) Hand calculation** (`fans.test.ts`), exact to 1e-9:

| f | cube | affinity s = 0.25 | EnergyPlus quartic | ASHRAE 90.1 G |
|---|---|---|---|---|
| 0.25 | 0.015625 | 0.07421875 | 0.0729591887 | 0.095903125 |
| 0.5 | 0.125 | 0.21875 | 0.1845183269 | 0.299975 |
| 0.75 | 0.421875 | 0.50390625 | 0.4639129168 | 0.604159375 |
| 1 | 1 | 1 | 0.999618567 | 0.9991 |

SFP from 600 Pa at η 0.6 = 1.000 W per l/s (1000 W per m³/s, SFP3); 450 Pa at 0.5 = 0.900.

Annual, a 30 l/s fan at that SFP (30 W design) on demand, people present 0.5 for 5 h and 1.0 for 5 h each weekday, none otherwise, least share 0, any hour, 261 weekdays (1 January a Monday): proportional 58.725 kWh; cube 44.04375; affinity s = 0.25 47.7140625; EnergyPlus quartic 46.3589594; ASHRAE 50.85878625. CO₂: 3 people, G 0.0052 l/s, 1000/400 ppm: 26 l/s needed at full presence (share 0.8667 of 30 l/s), 13 l/s at half.

**(b) EnergyPlus 25.2** (`validation/energyplus/134_fan_referee.py`): Brief 104's cooled room at Denver.
- **East room, fan electricity.** A ZoneHVAC:OutdoorAirUnit with a Fan:SystemModel (TotalEfficiencyAndPressure, 600 Pa, 0.6) on each case's curve, its outdoor-air schedule the hourly flow share; plus a Fan:VariableVolume case with the quartic. Gates: annual within 1 %, every hour within 2 % of design power.
- **West room, the heat.** Ideal loads with DesignSpecification:OutdoorAir per person: constant, DCV OccupancySchedule, and DCV CO2Setpoint (EnergyPlus's own CO₂ balance). Gates: outdoor air's annual W/K within 1 % (occupancy) and 15 % (CO₂); the room's heating saving from DCV within 10 % (occupancy) and 20 % (CO₂).

Results: `docs/audit/134/referee.md`.

**Follow-up (coordinator, 4 Dec, after the first run).** One CO₂ balance per room, shared by its entries; the air the room already gets (its leakage and vents from the run, `ZoneResults.co2_air`, and its other entries) is taken off the need. Weather-driven leakage, worked out within each step, is not counted (labelled). Gates unchanged.

**Review of PR #93 (4 Dec, `capabilities/review_131_132_134.md`).**
- M3, fixed: an MVHR's fan power from pressure and efficiency needs both fans, stated separately (above). Before, one fan's figures gave half the unit's power with nothing to say so.
- Low (L7), fixed: the VAV curve's citation now names the Fan:VariableVolume example in the Engineering Reference (Air System Fans), in the code, labels and these docs.
- **M4, open:** the CO₂ balance takes off the leakage the run works out before the step (`co2_air`, counted), but not leakage driven by weather inside each step (wind and stack). That air dilutes CO₂ in the room, so where it is large the engine asks for somewhat more fresh air than EnergyPlus would. The result says "weather-driven leakage not counted". Fixing it needs the previous step's leakage passed into the balance; not done in this brief.
