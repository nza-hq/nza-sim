# Brief 135 referee report: moisture and latent loads

Gates were fixed in `docs/briefs/active/135_moisture-and-latent-loads.md` and committed (db90a97) before any result was
seen. This report gives every run in the order it was made, including the misses, their causes and what changed.

## (a) Hand calculations (`frontend/src/thermal/engine/__tests__/moisture.test.ts`)

| | Hand | NZA | Gate | Result |
|---|---|---|---|---|
| A1 steady state: 50 m³ room, 0.010 m³/s outdoor air at 20 °C, x_out 0.0060, 2 people × 45 W latent (ASHRAE "seated, very light work"), room 22 °C. x_in = x_out + G/(ρ·q), ρ = 1.19282 kg/m³, G = 90 / h_g(22) = 3.5407e-5 kg/s | 0.0089684 kg/kg | 0.0089684 kg/kg (diff < 1e-15) | ±0.1 % | **pass** |
| A2 hot humid hour, held at 60 % RH: outdoor 32 °C, x_out 0.0200, room 24 °C. p_sat(24) = 2,985.1 Pa, x_max = 0.0111917, ρ_out = 1.12092, R = ρ·q·(x_out − x_max) + G = 1.3409e-4 kg/s, latent = R·h_g(24), h_g(24) = 2,545,555 J/kg | 341.33 W | 341.33 W | ±0.5 % | **pass** |
| A3 that latent served by a cooling system of SEER 3 (`moistureRun.test.ts`) | latent ÷ 3 on its own line | same | 1e-9 relative | **pass** |

The moisture balance also closes each hour to < 1e-9 kg in every test and every EnergyPlus case below (Rule 9).

## (b) EnergyPlus 25.2 (`scripts/135_moisture_referee.mts`)

One zone 10 × 5 × 3 m, People 4 × 130 W with sensible heat fraction 75/130 (55 W latent each) on an office schedule
(weekdays 08:00–18:00), ZoneInfiltration 0.5 ach (Outdoor density basis), ZoneVentilation 0.02 m³/s on the office
schedule, ideal loads at 20/24 °C always, AnalyticalSolution, 4 steps an hour. NZA's `runMoisture` is driven by
EnergyPlus's hourly zone air temperature, its infiltration and ventilation mass flows and (case S, and the coil) its
sensible cooling. Side checks every case: our ρ_out·q against EnergyPlus's infiltration mass flow 0.00–0.01 %; people's
latent against EnergyPlus's Zone People Latent Gain 0.00 %. Gates: B1 hourly x mean |Δ| ≤ 0.0002 and p95 ≤ 0.0005 kg/kg
(cases F, D); B2 latent cooling (D) ±5 % London and Tampa; B3 case S Tampa ±5 %; B4 latent heating (H) Golden ±5 %;
B5 case F hours above 70 % / below 30 % RH within ±5 % or ±50 h.

### Run 1, as specified (`01_as_specified.json`)

| Gate | London | Tampa | Golden |
|---|---|---|---|
| B1 F mean / p95 | 1.0e-4 / 4.9e-4 pass | **1.9e-3 / 6.8e-3 FAIL** | 1.1e-4 / 2.4e-4 pass |
| B1 D mean / p95 | 6.4e-5 / 2.8e-4 pass | 1.0e-4 / **5.6e-4 FAIL** | 1.0e-4 / 2.4e-4 pass |
| B2 D latent cooling | 179.5 vs 213.5 kWh **−15.9 % FAIL** | 2,809 vs 2,859 −1.8 % pass | 21.2 vs 29.0 (< 50 kWh, reported) |
| B3 S latent | – | 1,312 vs 1,815 **−27.7 % FAIL** | – |
| B4 H latent heating | – | – | 573.5 vs 630.4 **−9.0 % FAIL** |
| B5 F hours > 70 % | 424 vs 359 **FAIL** (+65 h) | 5,866 vs 3,607 **FAIL** | 36 vs 30 pass |

**Cause 1 (found, Rule 13): EnergyPlus's cooling dries the air even with no humidity control.** Case F in Tampa ran
0.0019 kg/kg wetter than EnergyPlus on average. EnergyPlus's ideal loads supplies its sensible cooling as air at its
minimum cooling supply temperature (13 °C) and "the supply air humidity ratio will never be allowed to exceed
saturation at the supply dry bulb temperature" (Input Output Reference, ZoneHVAC:IdealLoadsAirSystem;
`PurchasedAirManager.cc` CalcPurchAirLoads). A wet room that is being cooled is therefore dried to at most saturation at
13 °C (0.0093 kg/kg). With only "None", the spec's case F was not free moisture in EnergyPlus. The same limit adds to
the humidistat (D) and the SHR (S): EnergyPlus takes min(what the control asks, saturation at 13 °C). This is a
physical effect of a real cooling coil, not a fitting term, so NZA now models it as a stated input:
`moisture.cooling_coil_supply_c` (the coil's leaving air: flow for the hour's sensible cooling at that temperature,
supply at most saturated there). Not stated: cooling leaves the room's moisture alone, and the result says so.

### Run 2, coil stated at 13 °C (`02_with_coil_engine_outdoor_w.json`)

All of B1, B2, B3 and B5 passed (Tampa F mean 5.1e-5, D latent +0.01 %, S −0.57 %). B4 still failed: Golden latent
heating 573.5 vs 630.4 kWh, −9.0 %, with the mean humidity ratio matching to 2e-6.

**Cause 2 (found): the outdoor humidity ratio.** The engine's outdoor humidity ratio (`airflow.ts humidityRatio`, from
the dew point by Magnus) was 1.7e-4 kg/kg (mean absolute) from EnergyPlus's Site Outdoor Air Humidity Ratio. Diagnostic
run 3 (`03_diagnostic_energyplus_outdoor_w_golden.json`, EnergyPlus's own outdoor humidity ratio fed in) took Golden's
latent heating to −2.3 %, so this was the cause. Reconstructing EnergyPlus's value: from the dry bulb, **relative
humidity** and pressure with the ASHRAE (Hyland–Wexler) saturation pressure, each read between hours and averaged over
the hour's four steps, gives a mean absolute difference of 3.4e-7 kg/kg (dew point with Magnus: 9.9e-5, bias +6e-5).
In dry Golden winter air (x_out about 0.002, the 30 % RH floor about 0.0047) a +6e-5 bias is about 2–3 % of the lift
and showed up as 9 % less humidification. `moisture.ts` now takes EnergyPlus's method: RH-based, Hyland–Wexler, read
between hours as the run's outdoor temperature is. The sensible run's own outdoor humidity ratio (air density, wet
bulb, window films) is unchanged, to keep every existing number. Unifying the two is an open item.

### Run 4, final, coil not stated (`04_final_no_coil.json`)

This is the same as run 1 with cause 2 fixed. It shows what a user gets when cooling with no coil temperature stated.
London D −16.0 %, Tampa F mean 2.0e-3, Tampa S −27.7 %, all from cause 1 as expected; H now within 1.6 %.

### Run 5, final, coil at 13 °C (`05_final_coil_13c.json`): the comparison like for like

| Gate | London | Tampa | Golden | Result |
|---|---|---|---|---|
| B1 F x mean / p95, kg/kg | 1.3e-5 / 4.8e-5 | 1.7e-5 / 6.4e-5 | 2.8e-5 / 1.1e-4 | **pass** |
| B1 D x mean / p95 | 1.8e-5 / 7.6e-5 | 2.2e-5 / 9.0e-5 | 2.9e-5 / 1.1e-4 | **pass** |
| B2 D latent cooling, kWh | 213.7 vs 213.5 (+0.11 %) | 2,873.6 vs 2,859.4 (+0.50 %) | 29.5 vs 29.0 (+1.6 %, reported) | **pass** |
| B3 S latent cooling (Tampa) | 273.0 vs 272.3 (+0.25 %, reported) | 1,810.7 vs 1,815.0 (−0.24 %) | 384.0 vs 365.1 (**+5.2 %**, reported) | **pass** |
| B4 H latent heating (Golden) | 42.1 vs 42.6 (−1.1 %) | 15.7 vs 15.8 (−0.8 %) | 620.6 vs 630.4 (−1.55 %) | **pass** |
| B5 F hours > 70 % / < 30 % RH | 359/930 vs 359/926 | 3,585/211 vs 3,607/210 | 30/4,966 vs 30/4,962 | **pass** |

Recorded, not gated:
- **Golden case S, +5.2 %.** Cause not found. EnergyPlus's SHR branch limits overdrying through an enthalpy floor
  and a minimum supply humidity ratio, while NZA only stops at x = 0. Dry Denver air is where that could bind. This is
  not proven, so it is left as an open item. Tampa, the gated case, is −0.24 %.
- **Hours below 30 % RH in case H** (Golden 1,246 vs 2,317). When humidification holds the room exactly at 30 %, the
  hour's RH sits on the threshold, and "below 30 %" counts rounding either way. The count is not meaningful at a held
  setpoint.
- Remaining latent differences of about 1–2 %: EnergyPlus reports latent as supply flow × Δx × h_g at the *supply*
  temperature (13 °C cooling, up to 50 °C heating). NZA uses the room's temperature (stated in moisture.ts).
- The `side.outdoor_w_mean_abs_diff` column compares the hour's reading with EnergyPlus's hourly mean of interpolated
  values. It is not like for like; the like-for-like figure is the 3.4e-7 above.

## (c) Regression

`moistureRun.test.ts`: a document with no `moisture` has no moisture result and unchanged arrays. With a moisture balance
on one room, every room's temperatures, heating, cooling, breakdown and annual figures are bit-for-bit those without it.
The full thermal suite passes.
