# Brief 139 referee: future weather (morphing)

Gates were written in `docs/briefs/active/139_future-weather.md` (commit 824a46c) before any result was looked at.
Change factors used for both referees are the brief's **test deltas, not a climate projection**: ΔTEMP 1.5 K Dec–Feb,
2.0 K Mar–May and Sep–Nov, 2.5 K Jun–Aug; ΔTMAX = ΔTEMP + 0.5; ΔTMIN = ΔTEMP − 0.5; ΔRHUM −3 points; solar +4 %; wind −2 %.
Base weather: London Wea Ctr St James Park ISD-TMYx (sha256 0f082af3…, not committed). EnergyPlus 25.2.0, 4 steps an hour.

## (a) Hand calculation (`frontend/src/thermal/engine/__tests__/139_morph.test.ts`)

Generated year (dry bulb = 10 + month + a −6 … +6 K triangle; mean 10 + m, mean daily max 16 + m, min 4 + m):

| Hour | dbt0 | Month mean | α | Hand: dbt0 + ΔT + α(dbt0 − mean) | Morph | Gate |
|---|---|---|---|---|---|---|
| 1 Jan 15:00 | 17 | 11 | (2 − 1)/12 = 1/12 | 17 + 1.5 + 0.5 = 19.0 | 19.0 | A1 pass (1e-9) |
| 1 Jul 03:00 | 11 | 17 | (3 − 2)/12 = 1/12 | 11 + 2.5 − 0.5 = 13.0 | 13.0 | A1 pass |
| 10 Apr 09:00 | 14 | 14 | 1/12 | 14 + 2.0 + 0 = 16.0 | 16.0 | A1 pass |

London, 1 Jan 01:00: January mean 6.816 °C, mean daily max 9.255, min 4.287, α = (2.0 − 1.0)/(9.255 − 4.287) = 0.2013;
dbt = 5.2 + 1.5 + 0.2013·(5.2 − 6.816) = 6.375 °C; written 6.37 (2 decimals). Monthly α on London ranges 0.117 (May) to 0.241 (Feb).

| Gate | Result |
|---|---|
| A2 monthly mean = original + ΔT | generated: < 1e-9 K unrounded, < 0.005 K written; London written file: every month < 0.005 K — pass |
| A3 mean daily range grows by ΔTMAX − ΔTMIN | 12 → 13 K every month, < 1e-9 — pass |
| A4 RH shifted, dew point consistent | RH 70 → 67; RH from written dbt and dew point within 0.5 points on every London hour; Magnus by hand 20 °C/50 % → 9.261 °C — pass |
| A5 sun one factor, split kept | 400/500/150 → 416/520/156 Wh/m²; London annual global and diffuse ×1.040 (±0.001) — pass |
| A6 wind | 4.00 → 3.92 m/s — pass |
| A7 no future weather = today | choice, building figures and method notes identical with and without the new field (`sim2/run/__tests__/139_futureWeather.test.ts`) — pass |

## (b) EnergyPlus (`scripts/139_energyplus.mts`, numbers in `referee.json`)

Community centre example (`docs/examples/community_centre.plan.json`), NZA Sim's 15-minute run against EnergyPlus,
on the base file and on the morphed file written out (the same bytes the app sends every tier).

| Gate | Measure | Result |
|---|---|---|
| B0 | EnergyPlus severe errors (base, morphed) | 0, 0 (3 warnings each, as on the base file) — pass |
| B1 | max \|EnergyPlus Site Outdoor Air Drybulb − ours\| at each hour's last timestep, 8,760 h | 0.000 K; dew point 0.000 K; wind 0.000 m/s — pass |
| B2 | annual solar, morphed ÷ base | diffuse ours 1.04000, EP 1.04000; direct ours 1.04000, EP 1.04000 — pass |
| B3 | Δ heating (morphed − base) | NZA Sim −5,103 kWh (16,281 → 11,178), EnergyPlus −4,826 kWh (15,138 → 10,312); gap −5.7 % of EP's Δ (gate ±20 %) — pass |
| B4 | Δ cooling | NZA Sim +2,618 kWh (16,362 → 18,980), EnergyPlus +2,741 kWh (16,728 → 19,469); gap −4.5 % of EP's Δ (gate ±30 %) — pass |

Also reported (no gate): the main hall's hours above 25 °C air rise 2,900 → 3,718 (NZA Sim) and 2,898 → 3,723 (EnergyPlus).
The base heating and cooling equal Brief 126's community centre row (16,281 / 15,138; 16,362 / 16,728), so the base run is unchanged.

## What this does not show

- The test deltas are not a projection; no future-climate figure for London is claimed.
- Morphing keeps the base year's weather sequence (a property of the method, Belcher 2005): it is not a DSY of extreme
  summers. For TM52/TM59 compliance on CIBSE's DSYs, load the licensed DSY file and state it as future weather.
- The sky infrared step (Clark and Allen ratio) is NZA Sim's, not Belcher's; it is the same in both engines because both read the written file.
