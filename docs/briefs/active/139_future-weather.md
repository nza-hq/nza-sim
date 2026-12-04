# Brief 139: future weather

**Decision.** Linzie, 4 Dec 2026 (overnight capability list, item J): overheating checks (TM52, TM59, BB101; PRs #87/#88)
should be run on future weather, as CIBSE TM49 asks. CIBSE's TM49 DSY/TRY files are licensed, so NZA Sim cannot ship
them. A person with a licence loads them as any EPW. For everyone else NZA Sim can make a future year itself from a
present-day file and stated monthly change factors, by the method CIBSE TM49 and CCWorldWeatherGen use.

## Scope (Rule 10)

**Module.** Site weather only. No building physics changes. The run, the instant monthly estimate and EnergyPlus all
read the same weather, so a future year reaches every term that already reads weather.

**What is built.**
1. `thermal/engine/morph.ts` (new): Belcher, Hacker and Powell (2005) "shift and stretch" morphing of an hourly year
   by twelve months of stated change factors. Output: an EPW (text) whose rows are the original rows with the morphed
   fields replaced. The run reads that text through the same parser (`parseEpw`) and EnergyPlus is given the same text,
   so the two tiers cannot see different weather.
2. `sim2/run/weather.ts`: a weather choice carries `future`: either "morphed by <source, scenario, period>" or "a future
   weather file, as stated by the person" (CIBSE TM49 DSY/TRY are EPW format and load through the existing loader).
   Its `label` is "weather: <file>", "weather: <file> morphed by <source, scenario, period>" or
   "weather: <file> (future weather file: <stated>)".
3. Site weather panel: "Future weather" with three choices: as the file; morph this file by stated change factors
   (source, scenario and period typed, twelve months pasted); this file is already future weather (stated label).
   The label is shown wherever the weather is shown (weather panel, results strip, EnergyPlus column).

**Not built / not shipped.**
- **No change-factor library.** UKCP18 is Open Government Licence, but its monthly projections for London are only
  published as gridded/regional NetCDF on CEDA and the UKCP user interface (sign-in). From this build environment CEDA
  was refused by the network proxy (HTTP 403, 4 Dec 2026), and no small published monthly table for London was
  found. So NZA Sim ships **no** change factors: the person types or pastes them from a named source. No climate
  number is invented anywhere; the test deltas below are labelled test inputs, not projections.
- No future-weather setting in the model document (weather is a run choice today, not a document field): no schema change.
- Precipitation, wind direction, extraterrestrial radiation and present weather are not morphed (stated in the label notes).

## The method (Belcher, Hacker & Powell 2005, Building Serv. Eng. Res. Technol. 26(1) 49–61; Jentsch, Bahaj & James 2008, CCWorldWeatherGen manual)

For month m, with `<x>_m` the month's mean over the file's hours:

| Variable | Operation | Formula |
|---|---|---|
| Dry bulb | shift + stretch | dbt = dbt0 + ΔTEMP_m + α_m·(dbt0 − <dbt0>_m), α_m = (ΔTMAX_m − ΔTMIN_m) / (<dbt0max>_m − <dbt0min>_m) |
| Relative humidity | shift | rh = rh0 + ΔRHUM_m, held to 0–100 % |
| Dew point | derived | from dbt and rh, inverting the saturation pressure the engine already uses (Magnus, Alduchov & Eskridge 1996, `airflow.ts humidityRatio`) |
| Pressure | shift | p = p0 + 100·ΔMSLP_m (hPa) |
| Global, diffuse, direct normal | stretch (one factor) | x = x0·f_m, f_m = 1 + Δsolar_%/100, or f_m = 1 + ΔDSWF_m/<ghr0>_m for a W/m² change. One factor on all three keeps the file's own split (ghr = dhr + dnr·cos z holds as it did) |
| Illuminance (fields 16–19) | stretch | same f_m |
| Wind speed | stretch | ws = ws0·(1 + ΔWIND_m/100) |
| Total and opaque cloud | shift | c = c0 + ΔTCLW_m/10 (percentage points to tenths), held to 0–10, opaque ≤ total |
| Horizontal infrared | NZA Sim's step (not in Belcher) | IR = IR0 · [ε_CA(dp, N)·T⁴] / [ε_CA(dp0, N0)·T0⁴], the Clark & Allen sky EnergyPlus uses for a missing value, as a ratio; a missing IR stays missing |

<dbt0max>_m and <dbt0min>_m are the month's mean daily maximum and minimum (Belcher's definition). With ΔTMAX and ΔTMIN
not stated, α = 0 (a pure shift), and the label says so. Every factor not stated leaves its variable as in the file,
named in the notes. A month without ΔTEMP is a refusal (all twelve are needed); a file with missing-value codes (99.9,
999, 9999) in a field that is morphed is a refusal with its line number.

## Referee (written before any result was looked at)

**Test deltas (labelled "test deltas, not a climate projection"):** ΔTEMP 1.5 K Dec–Feb, 2.0 K Mar–May and Sep–Nov,
2.5 K Jun–Aug; ΔTMAX = ΔTEMP + 0.5 K; ΔTMIN = ΔTEMP − 0.5 K; ΔRHUM −3 points; solar +4 %; wind −2 %; no cloud or pressure change.
Base file: London St James's Park TMYx (not committed).

**(a) Hand calculation (`frontend/src/thermal/engine/__tests__/139_morph.test.ts`):**
- A1. Three hours of the base file worked by hand from the formula above (monthly mean, mean daily max/min, α, then
  dbt) equal the morph's value to 1e-9 K.
- A2. Each month's mean dry bulb of the morph (unrounded) = original + ΔTEMP_m to 1e-9 K; of the written EPW (2 decimals)
  to 0.005 K.
- A3. Each month's mean daily range of the morph = original range × (1 + α_m), i.e. the range changes by ΔTMAX − ΔTMIN, to 1e-9 K.
- A4. RH = rh0 + ΔRHUM (held to 0–100); RH recomputed from the written dry bulb and dew point is within 0.5 points of it.
- A5. Global, diffuse and direct normal each × f_m exactly (unrounded); ghr − dhr scales by f_m.
- A6. Wind × (1 + ΔWIND/100).
- A7. Regression: with no future weather the weather choice and a run on it are exactly today's (bytes, sha, summary).

**(b) EnergyPlus 25.2 (`scripts/139_energyplus.mts`, report `docs/audit/139/referee.md`):** the community centre
example (`docs/examples/community_centre.plan.json`), run by NZA Sim and by EnergyPlus on the base file and on the
morphed file written out.
- B0. EnergyPlus reads the morphed file with 0 severe errors.
- B1. Identical weather: EnergyPlus's own Site Outdoor Air Drybulb Temperature, Dewpoint and Wind Speed at each hour's
  last timestep equal NZA Sim's morphed hourly values, max |difference| ≤ 0.01 K (0.01 m/s) over all 8,760 hours.
- B2. EnergyPlus's annual Site Diffuse and Direct Solar Radiation, morphed ÷ base, equal NZA Sim's annual ratios within 0.5 %.
- B3. Heating response (morphed − base): same sign in both; |Δ_NZA − Δ_EP| ≤ 20 % of |Δ_EP|.
- B4. Cooling response (or, if the building has no cooling, the warmest zone's hours above 25 °C air): same sign in
  both; |Δ_NZA − Δ_EP| ≤ 30 % of |Δ_EP|.

A gate that fails is diagnosed (Rule 13) and recorded with its size; nothing is tuned.

## Results (after the build; gates unchanged)

All gates pass. Full numbers: `docs/audit/139/referee.md` and `referee.json`.

| Gate | Result |
|---|---|
| A1–A6 hand calculation | pass (1e-9 K unrounded; 0.005 K written) |
| A7 regression | no future weather: identical choice, figures and notes |
| B0 | 0 severe errors on the morphed EPW |
| B1 | EnergyPlus's own outdoor dry bulb, dew point and wind at every hour end equal ours: max difference 0.000 |
| B2 | annual diffuse and direct ×1.0400 in both |
| B3 | Δ heating NZA Sim −5,105 kWh, EnergyPlus −4,828 kWh (gap −5.7 % of EP's Δ; gate ±20 %) |
| B4 | Δ cooling NZA Sim +2,619 kWh, EnergyPlus +2,742 kWh (gap −4.5 %; gate ±30 %) |

**Files.** New: `thermal/engine/morph.ts`, `sim2/run/futureWeather.ts`, `sim2/run/FutureWeatherPick.tsx`,
`scripts/139_energyplus.mts`, tests `139_morph.test.ts` and `139_futureWeather.test.ts`. Small edits: `sim2/run/weather.ts`
(`future`, `weatherLabel`, `morphedWeatherBytes`), `worker.ts`, `client.ts`, `energyplusWorker.ts`, `energyplus.ts`
(`weather_label`), `seam.ts` (`Summary.weather.label`, `InstantEstimate.weather_label`, the morph's notes in
`method_notes`), `ResultsPanel.tsx` (weather panel, strip), `EnergyPlusCompare.tsx` (weather label under the table), `run.css`.
`epw.ts` needed no change: a CIBSE TM49 DSY/TRY is an EPW and loads as one (the loader takes 8,760 or 8,784 rows;
not tried on a real CIBSE file, which is licensed and not available here).

**Review (PR #95).**
- M3: missing-value codes are now kept, not morphed.
- M4: humidity is carried from the file's own dry bulb and dew point, so zero changes give the identical year. A4's reference was restated to match.
- The sky infrared note now states its computed change (+3.3 % on London with the test deltas).
- Re-run: all gates pass. Details are in `docs/audit/139/referee.md`.
