# Brief 130: heat pump and chiller performance curves

**Decision.** Linzie asked (4 Dec 2026, overnight capability list) for the calculation capabilities NZA Sim lacks to be built. This is item 130, the highest-value item that night: her end goal is realistic hourly load profiles per fuel, and today every heat pump turns heat into electricity with one fixed number (`efficiency_metric`, its SCOP) all year, so the hourly shape of heat-pump electricity is flat in COP and wrong in cold weather. `systems.ts`'s header says "Out of scope: plant curves, part load".

## Scope (Rule 10)

**Module.** Systems (CLAUDE.md "Systems module — scope"): per-system efficiency, now as a curve; and system capacity (Brief 120), now varying hour by hour for a heat pump or chiller that states a curve. No Building, Operation or envelope physics is touched.

**What is added.** An optional `performance` block on a heating or cooling `SystemGroup` (schema 2.12, optional field, no version bump):

- `kind: 'heat_pump'` (heating; source `ambient_air` or `ambient_ground`):
  - `points`: rated points as in manufacturer data / BS EN 14511 (`source_c`, `flow_c`, `cop`, `capacity_kw`), a full grid (every flow temperature at every source temperature), interpolated bilinearly in source and flow temperature, **or** `library`: a named generic curve.
  - flow temperature: the system's `design_flow_c`, or `flow_curve` (weather compensation: flow linear between two stated outdoor points, held at the end values outside them).
  - source temperature: outdoor dry bulb for `ambient_air`; a stated `source_c` (brine / water) for `ambient_ground`.
  - `delivers_to`: `'water'` (air-to-water, water-to-water) or `'air'` (air-to-air, VRF / split in heating), which sets the BS EN 14825 part-load formula and default Cd.
  - `min_modulation_ratio` (0–1]: the lowest output, as a share of the hour's capacity, at which it runs continuously (1 = on/off). Required (nothing is filled in).
  - `cd`: the degradation coefficient; null → BS EN 14825's default, labelled (0.9 for water, 0.25 for air).
- `kind: 'chiller'` (cooling: chiller, VRF, split): `points` of (`outdoor_c`, `eer`, `capacity_kw`), linear in outdoor dry bulb; same `delivers_to`, `min_modulation_ratio`, `cd`.

**Library curve (labelled).** `ruhnau2019_ashp` / `ruhnau2019_gshp` / `ruhnau2019_wshp`: Ruhnau, Hirth & Praktiknjo (2019), "Time series of heat demand and heat pump efficiency for energy system modeling", *Scientific Data* 6:189, quadratic regressions of COP on ΔT = flow − source, fitted to manufacturer data (Stiebel Eltron planning manual, EN 14511 test points): ASHP 6.08 − 0.09ΔT + 0.0005ΔT², GSHP 10.29 − 0.21ΔT + 0.0012ΔT², WSHP 9.97 − 0.20ΔT + 0.0012ΔT², with the paper's minimum ΔT of 15 K. The paper also multiplies by a constant 0.85 so the fits match field measurements (Günther et al., Fraunhofer ISE), which it attributes to losses seen in real installations. That factor is **not** applied: only cycling (BS EN 14825 Cd) and pumps (Brief 114, if stated) are counted, and other field losses are not. So a library curve's seasonal COP can be above a stated or measured SCOP (by up to the 15 % the factor would take off), and the result's label says so (review M2, PR #98). The source gives COP only, so a library curve needs the system's `capacity_kw`, held constant (stated as such).

**Defrost.** BS EN 14511 rated points at A2 and below are integrated values over the defrost cycle, so the stated points (and a curve fitted to such points) already include defrost; nothing is added, and the result says so.

**Part load (BS EN 14825:2022 §8 / Annex).** Each hour, PLR = heat (cooling) given ÷ the hour's capacity. At or above `min_modulation_ratio` the COP is the curve's (no part-load improvement modelled, stated). Below it the unit cycles, CR = PLR ÷ min_modulation_ratio, and
- water: COP_PL = COP × CR / (Cd·CR + 1 − Cd) (default Cd 0.9, as also in Regulation (EU) 813/2013 Annex I def. 44);
- air: COP_PL = COP × (1 − Cd·(1 − CR)) (default Cd 0.25, as in Regulation (EU) 206/2012 for air conditioners).

**Outside the table.** Each axis is clamped to the table's range (the edge value is used); the hours in which it was are counted and shown.

**Capacity inside the run (Brief 120).** A curve with points gives each hour's capacity at that hour's source and flow temperature. It enters the run where `capacity_kw` does today (`model.ts` plants → `network.ts` `plantLimit`), as an hourly array; the rooms go short when the heat pump cannot keep up, and the Brief 120 top-up by the rooms' other systems (a boiler, electric backup) works unchanged. A group with no `performance` follows exactly today's fixed-number path.

**Results.** `SystemsResults.curves[]`, one per curve group: hourly COP/EER, the seasonal figure the curve produced (heat ÷ electricity over the year), the stated `efficiency_metric` beside it (not used, so it is also listed in `not_modelled`), the hours cycling below minimum modulation, the hours outside the table, the capacity range, and the method label. Hours capacity-limited are the plant's own `hours_short` (one exposure, Rule 11). Shown on the Systems results panel with the label.

**Not in scope.** Part-load COP improvement of inverter units within their modulation range (needs part-load test data); defrost as a separate model; a chiller's condenser-water side; the hot water a heat pump heats first is still converted at the hot water system's own efficiency; a `water` source (the WSHP library curve is used with `ambient_ground` and a stated `source_c`).

## Referee (fixed before any result was looked at)

**(a) Hand calculation, BS EN 14825 bin method.** A test-fixture air-to-water table (W35 and W55 at A−7, A2, A7, A12; stated in the test, not a product), flow 35 °C, Pdesignh = the table's capacity at −10 °C (clamped to A−7), part-load line PL(Tj) = (Tj − 16)/(−10 − 16), BS EN 14825 Average climate bin hours (−10…15 °C, 4,910 h; the same table is Commission Regulation (EU) 813/2013 Annex III Table 5), min modulation 0.3, Cd 0.9, shortfall made up by an electric backup at COP 1. The hand calculation (written in the test, independently of the engine's code) gives SCOP_on; the engine (plantCurves functions on a synthetic year with one hour per bin-hour at Tj and that load, and its own capacity limit) gives the same quantity. **Gate: within 0.5 %.** Plus three hourly spot checks worked by hand (inside the table, below min modulation, outside the table) **to 1e-9**. Same for the library ASHP curve at W35 and W55 (**0.5 %**). Cooling: one hand-worked EN 14825 cooling-bin EER check on a chiller fixture (**0.5 %**).

**(b) EnergyPlus 25.2.** The cooled room (Brief 104/108/120's EnergyPlus model, Denver TMY3) with its west and east rooms on hot-water radiators (Brief 108's rating, flow 50 °C), the loop's source replaced by `HeatPump:PlantLoop:EIR:Heating` (AirSource, outdoor air node, Load control, minimum PLR 0, defrost None) given the same curve: CAPFT and EIRFT as `Table:Lookup` sampled from the engine's bilinear table on a 1 K grid (flow 30–60 °C, outdoor −30–40 °C; linear, constant extrapolation), EIRFPLR as a `Table:Lookup` of the EN 14825 water formula (min modulation 0.3, Cd 0.9). Engine 2: the same document with the heating group's `performance` as that table. Cases: `ample` (capacities ×1, never short) and `short` (capacities scaled so it is short in Denver's cold hours, with no backup).

Gates:
1. **Curve isolated:** EnergyPlus's own timestep heat, outdoor temperature and capacity fed through the engine's curve function give its electricity: annual electricity **within 1 %**, timestep COP mean absolute difference **within 2 %** (steps with output above 5 % of capacity).
2. **Whole model:** seasonal COP (heat ÷ electricity) **within 2 %**; annual heat-pump electricity **within 3 %** (predicted beforehand to be at risk: Brief 120 recorded a −3.6 % heat gap on this model with a district-heat source, `docs/audit/120/02_referee.json` `free`, which the electricity inherits); hourly COP, mean absolute difference over hours both run above 5 % of capacity, **within 2 %**.
3. **Short case:** room unmet hours within ±10 % or ±10 h (Brief 120's gate); hours the plant is short reported, not gated.

Recorded honestly in `docs/audit/130/referee.md` whatever the result.

## Backwards compatibility

No document field changes meaning. A document with no `performance` gives exactly today's numbers (regression test on the cooled room and on a capacity case, compared field by field with the run before this brief's code).

## Found by the referee (after the gates were fixed)

The first EnergyPlus comparison read the COP at the stated flow every hour (this brief had listed a lowered flow when short as out of scope). EnergyPlus reads its EIR at the water's actual outlet temperature (Engineering Reference eq 16.498), which in the short case fell to a median 42.4 °C in the short steps; the isolated electricity was +3.33 % (gate 1 %). Engine 2 already lowers a short wet plant's flow (Brief 120 P2b), so the curve's COP is now read at that flow (`PlantResults.flow_c_h`); the output stays at the stated flow, as EnergyPlus's. The first run is kept in `docs/audit/130/02_referee_run1_design_flow.json`; results and the misses that remain are in `docs/audit/130/referee.md`.
