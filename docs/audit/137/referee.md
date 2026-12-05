# Brief 137 referee: daylight-linked lighting

Spec: `validation/energyplus/137_daylight_spec.json`, committed in db2a9ce before either program ran. Gates: the
brief, `docs/briefs/active/137_daylight-linked-lighting.md`.

**Room.** 6 × 6 × 3 m, on Chicago O'Hare TMY3, the committed EPW.
- Window: one band 4.8 × 1.5 m, sill 0.9 m, glass only. VT 0.6, U 1.6, SHGC 0.4.
- Reflectances: floor 0.2, walls 0.5, ceiling 0.7, ground 0.2.
- Two reference points at 0.8 m, at 2.0 m and 4.5 m from the window. Each controls half the lighting, to 500 lux.
- Lighting: 10 W/m² on weekdays, 08:00 to 18:00. Without dimming this is 939.6 kWh a year, the same in both programs.

## (a) Hand calculations (`frontend/src/thermal/engine/__tests__/daylight.test.ts`, `handcalc.json`)

| Check | Engine | Hand | Gate | Result |
|---|---|---|---|---|
| a1 CIE overcast vertical sky component, unobstructed | 39.618 % | 39.618 % (closed form, 2(π/4 + 2/3)/3 ÷ 7π/9); BRE BR 209 39.6 % | ± 0.2 pt | pass |
| a2 uniform-sky SC, 4 rectangles | e.g. d 2 m: 4.5858 % | 4.5858 % (Hopkinson closed form) | ± 0.5 % | pass (≤ 1e-13 relative) |
| a3 CIE SC at 2.0 m / 4.5 m | 6.9437 % / 0.9970 % | 6.9437 % / 0.9970 % (semi-analytic, Simpson) | ± 0.5 % | pass |
| a4 overcast average IRC, ground 0.1 | 0.909 % | 0.897 % (BRE: τW(C R_fw + 5 R_cw)/(A(1−R)), C = 39) | ± 3 % | pass (+1.3 %) |

Worked daylight factor at each reference point, with VT 0.6 and ground 0.2:

| Point | Sky | Reflected | Total |
|---|---|---|---|
| 2.0 m | 4.17 % | 1.07 % | **5.24 %** |
| 4.5 m | 0.60 % | 1.07 % | **1.67 %** |

The 1.3 % in a4 is BRE's rounded C = 39, against the 39.6 % the integral gives.

## (b) EnergyPlus 25.2.0 Daylighting:Controls, SplitFlux (`validation/energyplus/137_daylight_referee.py`)

The EnergyPlus results are in `energyplus.json` and the engine's in `engine.json`, compared by `daylightReferee.test.ts`. EnergyPlus reported 0 severe errors in every run.

| Case | Engine kWh | EnergyPlus kWh | Diff | Gate | Result |
|---|---|---|---|---|---|
| south continuous | 370.0 | 362.8 | +2.0 % | b1 ± 15 % | pass |
| north continuous | 388.6 | 403.3 | −3.6 % | b1 ± 15 % | pass |
| south continuous-off | 157.0 | 137.2 | +14.5 % | b2 ± 20 % | pass |
| north continuous-off | 201.8 | 227.6 | −11.3 % | b2 ± 20 % | pass |
| south stepped (3) | 190.0 | 164.0 | +15.8 % | b2 ± 20 % | pass |
| north stepped (3) | 258.5 | 290.1 | −10.9 % | b2 ± 20 % | pass |
| **south on-off** | 275.4 | 227.6 | **+21.0 %** | b2 ± 20 % | **FAIL (recorded)** |
| north on-off | 409.5 | 455.2 | −10.0 % | b2 ± 20 % | pass |

- **b3, saving fraction with continuous dimming.** South: 0.606 in the engine, 0.614 in EnergyPlus. North: 0.586 and 0.571. Both pass (gate ± 0.10).
- **b4, hourly multiplier.** On 15 Jan, 10 Apr, 21 Jun and 15 Oct, over lit hours, the mean absolute difference is 0.015 south and 0.018 north. Both pass (gate ≤ 0.15).

### The miss, and its cause (Rule 13)

The south on-off case is 0.96 points over its gate. Nothing was adjusted. The cause was traced from EnergyPlus's hourly reference-point illuminance over the whole year (`runs/*/eplusout.sql`).

**1. In dim overcast hours, the two programs agree exactly.** Take hours with no beam in the hour or either neighbour, with low sun. EnergyPlus's daylight factor at the two points is 5.24 % and 1.61 % facing south, and 5.24 % and 1.61 % facing north (e.g. 28 Mar 17:00). The hand calculation gives 5.24 % and 1.67 %.

**2. In bright overcast hours, EnergyPlus's south and north diverge. Ours do not.** Facing south, EnergyPlus's daylight factor at 2 m rises to 7 to 10 %. Facing north it falls to about 4 %. Over all fully overcast lit hours:

| | Point 1 | Point 2 |
|---|---|---|
| EnergyPlus, south ÷ north (median) | 1.28 | 1.23 |
| Engine, south ÷ north | 1.00 | 1.00 |

The reason is EnergyPlus Engineering Reference eq. 7.62: s_is,os = max[(ε − 1)/0.2, (Δ − 0.05)/0.4]. Whenever the sky brightness Δ is above 0.05, EnergyPlus blends the overcast sky towards its intermediate sky, which is brighter towards the sun, even when there is no beam. The engine uses the CIE overcast distribution every hour. That is limit 1 of the method, stated in the brief and in `daylight.ts`.

**3. On sunny hours the same pattern holds.** The median engine ÷ EnergyPlus at the deep point is 0.91 facing south and 1.01 facing north. At the 2 m point facing south it is 0.70: there EnergyPlus also counts direct sun on the point, which the method leaves out (limit 2). That does not change the control, because both programs are well above 500 lux there.

**4. Why on-off misses and the other controls do not.** On-off switches on the 500 lux line at the deep point. Facing south, the engine has that point at 500 lux or more in 1,466 lit hours, against 1,693 in EnergyPlus. On-off turns every one of those hours into a full step. Facing north the bias runs the other way (787 against 591 hours), and the north on-off case is −10 %.

### Weather illuminance (reported, not gated)

The engine reads the EPW's illuminance fields. EnergyPlus works its own out from irradiance (Perez efficacy). Over the year:

| | EPW | EnergyPlus |
|---|---|---|
| Diffuse horizontal illuminance | 76,873 klx·h | 82,228 klx·h (+7 %) |
| Beam normal illuminance | 124,577 klx·h | 118,792 klx·h (−5 %) |

### Not refereed

- An obstruction angle other than 0.
- VT taken from g.
- A maintenance factor below 1.
- F_O. It is a stated multiplier, tested in `daylight.test.ts`.

These are all unit-tested, but not against EnergyPlus.
