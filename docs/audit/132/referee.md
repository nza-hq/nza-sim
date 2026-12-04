# Brief 132 referee: hot water store and pipe losses

4 Dec 2026. Spec and gates: [`validation/energyplus/132_distribution_spec.json`](../../../validation/energyplus/132_distribution_spec.json), committed with the brief (commit "Brief 132 Part 1") before any code or result. Nothing was tuned: no coefficient was changed after a result was seen.

## Result: every gate passes

### (a) Hand calculations (`frontend/src/thermal/engine/__tests__/distribution.test.ts`)

| Check | Hand | Engine | Gate | Pass |
|---|---|---|---|---|
| A1 store, 1.5 kWh/24h declared (BS EN 12897, 65/20 °C): UA = 1.5 × 1000 / 24 / 45 = 1.3889 W/K; 60 °C store, room held at 20 °C, 8,760 h | 486.7 kWh | 486.67 kWh (0.00 %) | ±0.5 % | ✓ |
| A3 pipe, 20 m × 0.2 W/mK, 57.5 °C water, room held at 21 °C | 1,279.0 kWh | 1,278.96 kWh (0.00 %) | ±0.5 % | ✓ |
| A3 the room's heating less cooling falls by the loss (no double count) | 1,279.0 kWh | 1,278.96 kWh | ±1 % | ✓ |
| A4 nothing stated: same hourly temperatures, heating and balance lines, bit for bit; full thermal suite unchanged (418 tests) | | identical | exact | ✓ |

Of A3's 1,279 kWh, 439 kWh came in hours the room was being heated ("useful"); the rest was taken out by cooling.

**A2: BS EN ISO 12241 against BS 5422:2009 Table 17.** 60 °C water in 15 °C still air, horizontal steel pipe, insulation λ 0.026 W/mK with ε 0.05 facing (the table's limits and thicknesses as the Non-Domestic Building Services Compliance Guide 2013 and the Kingspan Kooltherm Pipe BS 5422 bulletin tabulate them). The formula's loss at the tabulated thickness, as a share of the table's limit:

| Pipe OD mm | 17.2 | 21.3 | 26.9 | 33.7 | 42.4 | 48.3 | 60.3 | 76.1 | 88.9 | 114.3 | 139.7 | 168.3 | 219.1 | 273 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 17A (standard) | 0.900 | 0.946 | 0.997 | 0.901 | 0.930 | 0.968 | 1.001 | 0.916 | 0.923 | 0.951 | 0.977 | 0.883 | 0.891 | 0.913 |
| 17B (enhanced) | 0.984 | 0.911 | 0.963 | 1.007 | 0.943 | 0.965 | 0.915 | 0.951 | 0.985 | 0.916 | 0.949 | 0.970 | 0.904 | 0.923 |

Gates: every row ≤ 1.02 (largest 1.007, 33.7 mm at 17B), every 17A row ≥ 0.80 (smallest 0.883). ✓. Two rows sit just above 1.000 (60.3 mm 17A at 1.001, 33.7 mm 17B at 1.007): the table's thicknesses are whole 5 mm steps and the formula leaves out the steel wall and uses one convection correlation for every size; the gate allowed 2 %.

For scale: a 22 mm pipe with 25 mm of λ 0.035 insulation, ε 0.9, at 60 °C in 20 °C air loses 6.77 W/m (surface 23.5 °C), U' = 0.169 W/(m·K).

### (b) EnergyPlus 25.2 (`scripts/132_referee.mts` → [`referee.json`](referee.json))

The Brief 104 cooled room's three rooms (west, middle, east), London St James's Park TMYx, both engines at four steps an hour (the product's `QUARTER_HOUR_OPTIONS`; EnergyPlus through the product's translator and runner). A hot water system's 1.5 kWh/24h store at 60 °C stands in the west room; 30 m of its circulation at 0.25 W/mK and 57.5 °C runs through the east room. EnergyPlus gets each as its own stand-alone `WaterHeater:Mixed` (0.001 m³, modulating heater, held at the water temperature, off- and on-cycle loss coefficient to the zone = UA or U'L, all of the loss to the zone). Its "Water Heater Heating Energy" is the loss.

| Check | NZA Sim | EnergyPlus | Diff | Gate | Pass |
|---|---|---|---|---|---|
| free: store loss, kWh | 460.9 | 461.1 | −0.05 % | ±3 % | ✓ |
| free: pipe loss, kWh | 2,096.2 | 2,096.0 | +0.01 % | ±3 % | ✓ |
| heated: store loss, kWh | 425.8 | 426.1 | −0.05 % | ±3 % | ✓ |
| heated: pipe loss, kWh | 2,010.4 | 2,009.8 | +0.03 % | ±3 % | ✓ |
| free: west mean / highest air, °C | 22.12 / 37.73 | 22.09 / 37.74 | +0.03 / −0.01 K | ±0.3 / ±0.5 K | ✓ |
| free: middle mean / highest air, °C | 23.73 / 40.59 | 23.65 / 40.68 | +0.07 / −0.09 K | ±0.3 / ±0.5 K | ✓ |
| free: east mean / highest air, °C | 25.59 / 40.03 | 25.59 / 40.10 | 0.00 / −0.08 K | ±0.3 / ±0.5 K | ✓ |
| heated (21 °C): west's fall in heating with the losses, kWh | 228.5 | 230.5 | −0.9 % | ±5 % | ✓ |
| heated: middle's fall (heat through the partitions), kWh | 35.8 | 37.0 | −3.4 % | ±5 % | ✓ |
| heated: east's fall, kWh | 913.1 | 910.8 | +0.3 % | ±5 % | ✓ |

Reported, not gated: without the losses the rooms already differ by −0.3 %, −1.4 % and +0.2 % in heating (Brief 104's own gap) and by at most 0.1 K in temperature. The pipe raises the floating east room's mean air temperature by 5.3 K in both engines (20.33 → 25.59 °C; EnergyPlus 20.35 → 25.59 °C).

What this checks: the loss's dependence on the room's own temperature each step (a warmer room takes less: the free store loses 461 kWh against 426 kWh when the room is held at 21 °C, in both engines), that it is all heat into the room's air, and that in a heated room it takes the place of heating. What it does not check: the BS EN ISO 12241 U' (that is A2), EnergyPlus's `Pipe:Indoor` temperature drop along a run (a mean water temperature is stated instead), a schedule's on/off hours (both cases are continuous).

### (c) Example building

See [`example.md`](example.md).
