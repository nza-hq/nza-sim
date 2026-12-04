# Brief 132 (c): the student tower's corridor pipes, as pipework

Reported, not gated. 4 Dec 2026, London St James's Park TMYx, the 15-minute run.

**Building.** "Calder Court" from branch `sim2/student-tower` (`scripts/example_student_tower_plan.mts`), the 4-storey version (`upper: 3`, 63 zones, 1,680 m²), as designed on that branch. That branch does not yet hold PR 89's MVHR summer bypass, so its bedroom Criterion A count differs from the tower report's later tables. It was run in a scratch worktree merged with this branch (not pushed). The scenario script was changed locally to put the pipework on the communal hot water system.

**Pipework.** Each of the four corridors (48 m²) has a 30 m flow and a 30 m return of hot water secondary circulation: 60 m in all. Each is 28 mm pipe with 25 mm of λ 0.035 W/mK insulation and a painted finish (ε 0.9). Water is at 57.5 °C (60 out, 55 back), all year. BS EN ISO 12241 gives U' = 0.195 W/(m·K), so about 7.7 W/m² of corridor at 25 °C.

| Scenario | Heating MWh (demand) | Corridor highest air °C | Bedrooms failing TM59 (A / B) | Corridors over 28 °C | EUI kWh/m² |
|---|---|---|---|---|---|
| As designed (no pipe heat) | 5.96 | 30.2–31.8 | 42 (39 / 42) | 4 of 4 | 63.0 |
| 10 W/m² as equipment (the tower report's method) | 4.65 | 34.0–35.6 | 42 (42 / 42) | 4 of 4 | 81.1 |
| 60 m of circulation per corridor (this brief) | 5.23 | 32.2–33.7 | 42 (42 / 42) | 4 of 4 | 65.5 |

**The loss.** Each corridor's pipe loses 3.12–3.35 MWh a year, 13.1 MWh in all. All of it goes into the corridors: none is "useful", because the corridors (heated to 18 °C) never needed heating while the pipes ran. The communal heat pump (COP 2.8) makes it, using 4.67 MWh of electricity on the "Hot water circulation loss" line. Room heating falls by 0.73 MWh of demand, which is 0.49 MWh of electricity.

**Against the hand method.** The 10 W/m² equipment entry overstated the corridor heat by about 30 % (480 W against about 370 W). It also gave no weight to the corridor's own temperature. It metered that heat as small-power electricity at COP 1, which raised the EUI by 18 kWh/m². This brief's pipework instead makes the heat on the hot water plant at its COP: +2.5 kWh/m².

Corridors peak 1.8–2.0 K cooler than with 10 W/m², and 1.8–1.9 K warmer than with no pipe heat. Bedroom Criterion A fails in all 42 bedrooms either way on this branch's model.
