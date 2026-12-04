# Brief 135: moisture and latent loads

**Decision.** Linzie, 4 Dec 2026 (overnight capability list, item "moisture and latent loads"). Today the hourly run has
no moisture balance: `airflow.ts` takes the outdoor humidity ratio for the room too ("no moisture is added in a room"),
people's and equipment's latent heat is not tracked (`gains.ts`: "Not here (as today): latent heat"), and cooling is
sensible only. This brief adds a per-room moisture balance, optional dehumidification and humidification, and the latent
energy they take, each as its own displayed line.

## Scope (Rule 10)

**Modules.**
- *Operation / internal gains*: the moisture people give off (latent W per person, from the space's occupancy) and other
  stated moisture sources (kitchens, showers: g/h on a schedule).
- *Systems*: dehumidification and humidification of a cooled or heated room, the latent energy they need, and the fuel
  their system draws for it at its own efficiency.
- *Building*: none. No envelope term changes. Outdoor air flows are read from the run (infiltration, vents, windows,
  mechanical ventilation), never recomputed differently.

**Not in scope.** Moisture stored in surfaces (EnergyPlus EMPD / HAMT), condensation on surfaces, moisture moving between
rooms (Brief 138 adds air between rooms; until then each room's balance is with outdoor air only, stated), feedback of the
room's humidity into the sensible run (air density, ISO 15099 window film: they keep the outdoor humidity ratio, as
today), an apparatus-dew-point coil model (needs a supply air flow the ideal run does not have: refused by name), the
EnergyPlus translator (`toEnergyPlus.ts`, owned tonight by Brief 133; the "Run in EnergyPlus" tier keeps "moisture not
modelled" and says so).

**Tiers.** The hourly run (both solvers). The instant monthly estimate is untouched.

**Backwards compatible.** All new fields are optional, no SCHEMA_VERSION bump. A zone without `moisture` gets no moisture
balance and today's numbers exactly (regression test). The balance does not feed back into the sensible run, so a zone
*with* `moisture` also keeps its sensible heating and cooling unchanged; only the latent lines are added.

## The method (engine file `frontend/src/thermal/engine/moisture.ts`)

Per zone, each step, the room air's humidity ratio x (kg water per kg dry air), as EnergyPlus's moisture
predictor-corrector writes it (Engineering Reference 25.2 §2.4, eq. 2.29; `ZoneTempPredictorCorrector.cc`
`correctHumRat`, AnalyticalSolution branch):

    ρ·V·M · dx/dt = Σ_i ṁ_i·(1 − ε_i)·(x_out − x) + G_people + G_sources − R_dehum + S_humid

- ṁ_i: outdoor dry air coming in on each path, kg/s, from the flows the run already has: infiltration (q50 or ach),
  permanent vents (coefficient × wind), mechanical/natural ventilation entries (flow × running fraction), and under
  weather-driven air the run's own recorded inflow (kg/h). Volumetric flows → mass at the outdoor air's density
  ρ(p, θ_e, x_out) (EnergyPlus's Density Basis "Outdoor" default; `airflow.ts rhoAir`).
- ε_i: the latent (moisture) recovery of an MVHR entry, its stated `recovery_latent_pct` / 100 (an enthalpy wheel);
  **not stated: 0** (a plate heat exchanger recovers no moisture; this is the physics of the device, not a fill-in).
- G_people = N·presence·L / h_g(θ_air): L latent W per person: the occupancy profile's `latent_w_per_person` when stated,
  else the zone's `moisture.people_activity` read from ASHRAE Handbook—Fundamentals Ch. 18 Table 1 (adjusted M/F latent
  W at 24 °C; labelled with the row). Both stated: refused (keep one). Neither: refused by path. h_g = 2,500,940 +
  1,858.95·θ J/kg (EnergyPlus `PsyHgAirFnWTdb`, the vapour enthalpy it divides latent gains by).
- G_sources: each `moisture.sources[]` entry's g/h × its schedule's hourly fraction (a document schedule, or always).
- M: `moisture.capacitance_multiplier`, the humidity capacity multiplier of EnergyPlus's
  ZoneCapacitanceMultiplier:ResearchSpecial. Not stated: 1, which is EnergyPlus's own default (labelled
  "EnergyPlus default").
- ρ in ρ·V·M: the room air at its pressure, temperature and humidity (EnergyPlus `PsyRhoAirFnPbTdbW` of the zone).
- Solved exactly over each step with the step's coefficients held (EnergyPlus's AnalyticalSolution):
  x_end = (x_0 − B/A)·e^(−A·Δt/C) + B/A, with A = Σṁ(1−ε), B = Σṁ(1−ε)x_out + G, C = ρVM. x is capped at saturation at
  the room's temperature (EnergyPlus does the same: condensation in the air is not tracked). Steps per hour follow the
  run's; the outdoor humidity ratio between hours follows the run's outdoor temperature rule (hold or linear).
- RH = p_v / p_sat(θ_air), p_v = p·x / (0.621945 + x), p_sat by the same Magnus form as `airflow.ts humidityRatio`.

**Dehumidification** (`moisture.dehumidify`, optional), in the hours the zone's cooling is available (its cooling
setpoint is set that hour), as EnergyPlus's ideal loads with a humidistat:
- `max_rh_pct`: hold x at or below the humidity ratio at that RH and the hour's air temperature;
- `max_w_kg_per_kg`: hold x at or below the stated humidity ratio;
- `shr` (a constant sensible heat ratio, EnergyPlus's ConstantSensibleHeatRatio): while the zone is being cooled,
  latent = sensible cooling × (1/SHR − 1), never drying the room below x = 0;
- `adp` (apparatus dew point / bypass factor): **refused** with its reason (needs supply air flow).
The moisture removed R (kg/s) is what holds x at the limit over the step (from the same exact solution). Latent cooling
W = R·h_g(θ_air) (EnergyPlus's ideal loads report latent as supply flow × Δx × h_g at supply temperature; stated).

**Humidification** (`moisture.humidify.min_rh_pct`, optional), in the hours the zone's heating is available: the moisture
added S that holds x at or above the humidity ratio at that RH; latent heating W = S·h_g(θ_air). Served by the zone's
heating systems at their efficiency (stated: a steam humidifier's own efficiency is not modelled; listed in
not_modelled-style "assumes" on the result).

**Energy (Rule 9).** Latent cooling is a demand of its own, served by the zone's cooling systems by their shares and
converted to fuel by each system's SEER, shown as its own line ("latent cooling", "humidification"); never folded into
the sensible cooling line. `zone_demand` gets `cooling_latent` / `humidification` lines, `GroupResult` a `latent_kwh`.
A check (as `checkServed`) holds the systems' latent served to the moisture balance's latent total.

**Outputs (each labelled with its method).** Per zone: hourly x and RH, latent cooling W and humidification W; annual:
hours above 70 % RH and below 30 % RH (all hours, and hours in use), latent cooling kWh, humidification kWh, RH min/mean/
max; the moisture balance in kg per line (outdoor air per path, people, each source, dehumidification, humidification,
storage) closing every hour (Rule 9: the integrand is the display). The method label:
"Moisture balance, EnergyPlus analytical solution (Eng. Ref. §2.4); people latent from <source>".

**Stated not used.** A zone without `moisture`: an occupancy profile's `latent_w_per_person` and a ventilation entry's
`recovery_latent_pct` go to `not_modelled` (they were silently ignored before).

## Referee spec (written and committed before any result was looked at)

### (a) Hand calculations (test `moisture.test.ts`, numbers recorded in `docs/audit/135/referee.md`)

A1. **Steady state.** Room 20 m² × 2.5 m. Outdoor x_out = 0.0060 kg/kg at 20 °C, 101,325 Pa; outdoor air 0.010 m³/s
(ρ_out from `rhoAir`); 2 people at 45 W latent (ASHRAE "seated, very light work"); room at 22 °C. Run 200 hours
constant. Hand: x_in = x_out + G/(ρ·q), G = 2·45/h_g(22). **Gate: |x − hand| ≤ 0.1 % of hand.**

A2. **Latent cooling, hot humid hour, steady.** Same room, outdoor 32 °C x_out = 0.0200, 2 people at 45 W, room held at
24 °C, dehumidify to 60 % RH. Hand: x_max = 0.621945·0.6·p_sat(24)/(p − 0.6·p_sat(24)); R = ρ·q·(x_out − x_max) + G;
latent W = R·h_g(24). **Gate: within 0.5 % of hand.**

A3. **Energy.** The A2 latent served by one cooling system of SEER 3 draws latent/3 of electricity, on its own line.
**Gate: exact (1e-9).**

### (b) EnergyPlus 25.2 (script `scripts/135_moisture_referee.mts`, runs in `docs/audit/135/`)

One zone, a 10 × 5 × 3 m box, light construction, with:
- `People`: 4 people on an office schedule, activity 130 W, Sensible Heat Fraction 75/130 (so 55 W latent each);
- `ZoneInfiltration:DesignFlowRate` 0.5 ach constant (Density Basis Outdoor default);
- `ZoneVentilation:DesignFlowRate` 0.02 m³/s on the office schedule (Natural/Exhaust-free, Density Basis default);
- `ZoneHVAC:IdealLoadsAirSystem`, thermostat 20/24 °C always, Dehumidification Control Type Humidistat with
  `ZoneControl:Humidistat` at 60 % RH (case D); ConstantSensibleHeatRatio 0.7 with Minimum Cooling Supply Air Humidity
  Ratio 0.0001 (case S, so the SHR is not clipped by EnergyPlus's 0.0077 default); Humidistat humidification at 30 %
  (case H); None (case F, free moisture);
- `ZoneAirHeatBalanceAlgorithm` AnalyticalSolution, 4 time steps an hour.

NZA's moisture balance (`moisture.ts`) is run on the same inputs (people, schedule, flows, setpoints), driven by
EnergyPlus's own hourly zone air temperature and its reported infiltration and ventilation mass flows, so the moisture
physics is compared on its own (the sensible run is refereed by Briefs 103–126). Weathers: London St James's Park TMYx
(scratchpad), Tampa FL TMY3 (hot humid) and Golden CO TMY3 (Denver, dry) from EnergyPlus's WeatherData.

**Gates (fixed before looking):**
- B1. Hourly zone humidity ratio, cases F and D, each weather: mean |Δx| ≤ 0.0002 kg/kg and 95th percentile |Δx| ≤
  0.0005 kg/kg over 8,760 h.
- B2. Annual latent cooling ("Zone Ideal Loads Zone Latent Cooling Energy"), case D: within ±5 % (London and Tampa;
  Golden reported, and gated only if above 50 kWh).
- B3. Case S (Tampa): annual latent cooling within ±5 %.
- B4. Case H (Golden): annual latent heating ("Zone Ideal Loads Zone Latent Heating Energy") within ±5 %.
- B5. Case F: hours above 70 % RH and below 30 % RH (from EnergyPlus's Zone Air Relative Humidity) within ±5 % or ±50 h,
  whichever is larger.
A miss is recorded with its magnitude and cause (Rule 13), never tuned.

### (c) Regression

A document with no `moisture` produces bit-for-bit today's results (zones, breakdown, systems). The full thermal suite
passes.

## Parts

1. This brief and the referee spec (committed first).
2. `moisture.ts` + schema fields (optional) + hand-calc tests (A1–A3).
3. Wiring: `model.ts` (flows, results `moisture`), `results.ts` read helpers, `systems.ts` latent lines; regression test.
4. UI: the room results show RH, hours > 70 % / < 30 %, latent kWh with the method label; systems show the latent lines.
5. EnergyPlus referee, `docs/audit/135/referee.md`; STATUS.md; capability note.

## After the referee (recorded, not tuned; `docs/audit/135/referee.md`)

The first run, as specified, failed B1–B5 in places. Two causes were found, and both are EnergyPlus's own physics or method:
1. **The cooling coil dries the air.** EnergyPlus's ideal loads supplies sensible cooling at 13 °C, never above
   saturation there, even with no humidity control. This is now a stated input, `moisture.cooling_coil_supply_c`. When
   it is not stated, cooling leaves the moisture alone, and the result says so in `assumes`.
2. **The outdoor humidity ratio.** EnergyPlus takes it from dry bulb, RH and pressure, with the ASHRAE (Hyland–Wexler)
   saturation pressure, read between hours. The engine's own (dew point, Magnus) ran 6e-5 kg/kg high. `moisture.ts` uses
   EnergyPlus's method, and RH and saturation use the same p_sat. The sensible run keeps its own, unchanged (open item).

With the coil stated at EnergyPlus's 13 °C, all gates pass. The `adp` refusal now points to `cooling_coil_supply_c`.

## After the independent review (PR #99)

- **M6 (Rule 9), fixed:** latent fuel had gone into the 'cooling' / 'heating' end-use lines. It now has its own lines, 'cooling_latent' and 'humidification' (systems.ts `latent_fuel_kwh`, `groupDrawsByEndUse`). They carry through to the totals, the hourly lines, the explorer and the Sankey. A test checks that the lines sum to the totals.
- **M7 (Rule 11), queued as its own brief:** unify the outdoor humidity ratio. moisture.ts uses Hyland–Wexler from RH; the sensible run uses Magnus from the dew point. Moving the sensible run changes existing numbers, so it is not done here (STATUS Suggestions).
