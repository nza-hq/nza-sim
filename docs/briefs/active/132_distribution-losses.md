# Brief 132: hot water storage and distribution losses, and pipe heat into rooms

**Decision.** Linzie asked (3–4 Dec 2026, overnight capability round) for the calculation capabilities NZA Sim lacks to be built. The student tower stress test (`/mnt/project-files/nza-sim/overnight-dec/student_tower.md`, 4 Dec small hours) found that communal pipe heat in corridors, entered by hand as 10 W/m² of equipment, takes bedroom TM59 Criterion A failures from 2 to 34 of 42 and every corridor over 28 °C. Today the hot water store "loses nothing standing" (`hotWater.ts`), and `systems.ts` lists distribution and standby losses as out of scope. Pipe heat matters twice: as energy the plant must make, and as heat into the room it runs through.

## Scope (CLAUDE.md process rule 10)

**Module.** Systems. The store and the pipes belong to a heating or hot water system (`system_groups[]`), so they are removed with the systems at "Fabric only" and "+ Spaces" (Rule 8: removed, never muted) and arrive at "+ Systems". Their heat enters the hourly run as a heat source in the room they sit in. Nothing in the Building or Operation module changes.

**Tiers.** The hourly run (tier 2) takes the losses. The monthly estimate (tier 1) runs at Fabric and Spaces only and does not see systems, so it is unchanged. "Run in EnergyPlus" (tier 3) carries each loss in a room as EnergyPlus's own `WaterHeater:Mixed` with its loss to that zone (Part 4).

**Backwards compatible.** Every new field is optional, no schema version bump. A document with none of them gives exactly today's numbers (regression test).

**Not in scope.** Dead legs (the water left in a branch after a draw cools; its loss depends on the draw pattern), primary pipework between a boiler and its cylinder, heat networks at network level, a store on a boiler's priority circuit (refused today, Brief 120), the pipes' share of heat by radiation (all to the room air, as EnergyPlus's water heater gives its loss).

## The method

### 1. Store standing loss (hot water systems)

`system_groups[i].store_loss` on a hot water system:
- `loss`, one of:
  - `{ declared_kwh_per_24h }`: the declared standing heat loss, BS EN 12897:2016 (the figure on the ErP label, Regulation (EU) 812/2013), measured with the store at 65 °C in 20 °C air. The store's heat loss coefficient is UA = declared × 1000 / 24 / 45 W/K.
  - `{ ua_w_per_k }`: the coefficient stated directly.
  - `{ area_m2, insulation_mm, conductivity_w_mk }`: the store's insulation as a flat layer plus one surface resistance, UA = A / (t/λ + R_s) with R_s = 0.13 m²K/W (BS EN ISO 6946 inside surface resistance, horizontal heat flow), labelled.
- `location`: `{ kind: 'zone', zone_id }` (the room it stands in: its loss is a heat gain to that room, worked out each step at the room's own air temperature), `{ kind: 'fixed', ambient_c }` (an unheated space at a stated temperature), or `{ kind: 'outdoor' }` (outdoor air, hour by hour).
- The store is at `services.dhw.storage_setpoint_c` all year. Loss each step = UA × (T_store − T_air).

### 2. Pipework (hot water secondary circulation, and wet heating)

`system_groups[i].pipework[]` on a hot water or heating system, each run:
- `location` as above.
- `length`: `{ m }`, or `{ m_per_m2 }` of the floor of the zone it runs through (zone location only).
- `water_c`: the run's mean water temperature (stated; e.g. 60 °C flow and 55 °C return gives 57.5).
- `loss`, one of:
  - `{ w_per_m_k }`: the linear heat loss coefficient stated (W per metre per kelvin; a manufacturer's W/m at a stated ΔT divided by that ΔT).
  - `{ outside_diameter_mm, insulation_mm, conductivity_w_mk, emissivity }`: BS EN ISO 12241 (the method BS 5422 is calculated with): cylindrical conduction through the insulation plus the outer surface film, U' = 1 / ( ln(D_o/D_i) / (2πλ) + 1/(π D_o h_se) ), with h_se = h_r + h_cv, h_r = ε σ (T_s⁴ − T_a⁴)/(T_s − T_a), h_cv = 1.25 (ΔT_s/D_o)^¼ (horizontal pipe, laminar free convection), solved for the surface temperature T_s at the water temperature and 20 °C still air. The pipe wall's own resistance is neglected (steel or copper). U' is fixed for the run (labelled "rated at 20 °C still air"); the hourly loss uses the room's air temperature.
- When it is hot: `runs: 'continuous'` (every hour of its season) or `'schedule'` (`schedule_ref`, the fraction of each hour), and `season_months` (null: all year). Hot water circulation runs as its circulation pump does today: all year, unless a schedule is stated. Review M2 (4 Dec): a heating system's run hot continuously must state its `season_months`; without them it is refused by path. Its pumps follow the months stated, else the months with load (Brief 114); the pipework keeps the first half of that rule, since the months with load are not known before the run and the pipe heat itself changes them.
- Loss each step = U' × L × (T_water − T_air) × the hour's on-fraction.

### 3. In the run, and no double counting

Each loss in a room is a conductance G = UA (or U'·L·on) from the room's air node to a source held at the water temperature: G·(T_water − θ_air) enters the room's air balance each step, solved with the room (`network.ts`, `sources`). So a warm room takes less heat from the pipe, and in winter the pipe heat replaces heat the emitters would have given: the room's heating demand falls by it. That share is "useful"; the plant still makes it, as pipe loss, not as room heating. The room's balance shows one line per store or run ("Hot water store", "Pipework"), so the balance closes (Rule 9). A loss to a fixed temperature or outdoors heats no room.

### 4. In Systems (Rule 9: displayed lines)

Three new end uses, each the system's fuel at its efficiency: `dhw_storage_loss` ("Hot water store loss"), `dhw_distribution_loss` ("Hot water circulation loss"), `heating_distribution_loss` ("Heating pipework loss"). Each loss is labelled with its method and source, with its heat (kWh), the part into heated rooms while they were being heated (useful) and the fuel. A water heater with an output (Brief 120) keeps its store and circulation hot first: its output for the taps each hour is its capacity less that hour's losses. Not modelled and listed: the losses are not taken from a heating plant's capacity or from a boiler's hot-water-first reservation (Brief 120); dead legs.

Defaults: none are filled. A loss is modelled only where it is stated; every figure is the person's (or a named `default_from`).

## Referee (fixed before any result was looked at)

### (a) Hand calculations (tests in `thermal/engine/__tests__/distribution.test.ts`)

- **A1 store, declared.** 1.5 kWh/24h declared (BS EN 12897, 65/20 °C): UA = 1.5 × 1000 / 24 / 45 = 1.3889 W/K. A store at 60 °C in a room held at 20 °C every hour (heating and cooling both at 20 °C): 1.3889 × 40 × 8,760 / 1000 = 486.7 kWh a year. **Gate: engine within ±0.5 %.**
- **A2 pipe formula against BS 5422.** BS 5422:2009 Table 17 (non-domestic hot water, 60 °C water in 15 °C still air, horizontal steel pipe), as the Non-Domestic Building Services Compliance Guide 2013 and the Kingspan Kooltherm Pipe BS 5422 technical bulletin tabulate it: the most heat loss allowed per pipe size, with the thickness of λ 0.026 W/mK, ε 0.05 insulation that meets it (Table 17A standard, 17B enhanced; 14 sizes, 17.2 to 273 mm). **Gates:** (i) at the tabulated thickness the formula's loss (at 60/15 °C, the table's conditions) is no more than 1.02 × the table's limit in every row of 17A and 17B; (ii) in every row of 17A it is at least 0.80 × the limit (the thickness is the thinnest 5 mm step that meets it, so the loss sits near the limit).
- **A3 annual pipe loss.** 20 m at 0.2 W/mK stated, water 57.5 °C, in a room held at 21 °C every hour: 0.2 × 20 × 36.5 × 8,760 / 1000 = 1,279.0 kWh. **Gates:** engine within ±0.5 %; the room's heating less cooling falls by the same, within ±1 % (the heat is a gain to the room, not lost twice).
- **A4 regression.** The same document without the new fields: every zone's heating, cooling and hourly air temperature, and every systems line, identical to before (bit for bit).

### (b) EnergyPlus (`scripts/132_referee.mts`, EnergyPlus 25.2, London St James's Park TMYx)

A small building through the product's own path (`simulate` → `energyPlusInput` → EnergyPlus): the Brief 104 cooled room's two rooms (west, east), plain fabric, with a hot water system whose 1.5 kWh/24h store (60 °C) stands in the west room and whose 30 m of circulation pipe (57.5 °C mean, 0.25 W/mK) runs through the east room. EnergyPlus gets each as its own `WaterHeater:Mixed` (stand-alone, held at its temperature by a modulating heater, its off- and on-cycle loss coefficient to ambient = our UA or U'L, all of its loss to the zone). Two cases:
- **free:** no heating or cooling (rooms float);
- **heated:** both rooms heated to 21 °C (ideal loads), no cooling.

**Gates:** per loss, annual heat (our loss against EnergyPlus's water heater energy) within ±3 %; in the free case each room's mean air temperature within ±0.3 K and its highest within ±0.5 K of EnergyPlus; in the heated case, each room's fall in heating with the losses (against the same case without them) within ±5 % of EnergyPlus's fall. The no-loss runs' own gap is reported (Brief 104's), not gated.

### (c) Example building

The student tower's "corridor pipes 10 W/m²" scenario recast as pipework (if the branch's script runs), else the community centre on main with a stated cylinder and circulation: the effect on heating, hot water energy and the hottest room, reported, not gated.

## Parts

1. **This brief** (committed before any code).
2. **Engine:** `schema/model.ts` (optional fields + checks), `engine/distribution.ts` (new: UA and U', each loss's conductance and hours, refusals by path), `engine/network.ts` (`sources`: a conductance to a held temperature per zone; one more term), `engine/model.ts` (sources into the run, one breakdown line per loss, `results.distribution`), `engine/results.ts`. Tests A1–A4.
3. **Systems and display:** `engine/systems.ts` (three end-use lines, labelled losses, water heater capacity less losses), `engine/hotWater.ts` (hourly capacity), `sim2/run` (seam, words, results panel, flows, profiles).
4. **EnergyPlus:** `energyplus/toEnergyPlus.ts` (`WaterHeater:Mixed` per loss in a room), `scripts/132_referee.mts`, `docs/audit/132/referee.md`.
5. **Close:** example run, STATUS.md.
