# Brief 138 referee: air between rooms

Gates were written in `docs/briefs/active/138_interzone-air.md` (commit 2cb29b8) before any result was seen. Nothing
was tuned. Numbers below are from `frontend/src/thermal/engine/__tests__/brief138_interzone.test.ts` (a) and
`scripts/138_interzone_referee.mts` → `docs/audit/138/referee.json` (b).

## (a) Hand calculation: all pass

| | what | gate | result |
|---|---|---|---|
| a1 | door 0.9 × 2.1 m, Cd 0.6, 22/18 °C: Q = 0.6·(0.9/3)·√(9.80665·2.1³·4/293.15) = 0.2004 m³/s; grille 0.1 m² × 0.3 m; open link 4 × 2.7 m; ρ·c_p of moist air; the document reader's link conductance × open fraction × schedule, and a transfer's | 1e-12 rel. | pass |
| a2 | two rooms, steady: A held at 20 °C, B free losing 30 W/K to 0 °C, partition + door; B by bisection on UA_p·(20 − θ) + ρc·Q(ΔT)·ΔT = H_out·θ | 1e-6 K / 1e-6 rel. | pass |
| a3 | the same with 50 l/s A→B and no door (linear) | 1e-6 K / 1e-6 rel. | pass; A's heating is the partition's only (transfer leaves A's balance unchanged) |
| a4 | cooled room (Denver) with a door and a transfer: every hour closes, breakdown sums to zero, door lines cancel, transfer heats only the receiving room | ≤ 1 Wh | pass |
| a5 | open link 6 × 2.7 m between two 30 m³ rooms at one step an hour (explicit coupling would need Δt·2g/C ≈ 750 < 2), 10 K apart | decays, no sign change | pass |
| a6 | `interzone_air` absent vs `[]`: identical hourly arrays and breakdowns; refusals by path | identical | pass |

Regression against `main` (ab836e7), the app's run options (quarter hours), London St James's Park TMYx, every hourly
heating, cooling and air temperature array hashed: community centre `e10d86b51508347f` on both, extended school
`2a81f12fde8c292c` on both: identical. The full thermal suite passes (41 files, 421 tests, 6 skipped as before).

## (b) EnergyPlus 25.2

Two rooms 4 × 6 × 2.7 m side by side (Brief 104 constructions and window, 0.3 ach, contents 10 kJ/K·m²), A heated 20 °C
and cooled 24 °C, B free; London St James's Park TMYx; the run at the app's options (quarter hours, EnergyPlus's films);
EnergyPlus from the translator. 0 severe errors in every case.

**Case 0, no opening (baseline agreement, no gate).** A heating 1,368 vs 1,381 kWh, cooling 658 vs 653; B mean 20.50 vs
20.48 °C, hourly RMS 0.12 K.

**Case 1, 100 l/s each way** (ours: one stated transfer that returns, `balance: 'returns'`; EnergyPlus: the
translator's ZoneCrossMixing. Re-run after the review fix M2; every number is the same as the first run with two
opposing transfers and two ZoneMixing).

| gate | ours | EnergyPlus | difference | limit | |
|---|---|---|---|---|---|
| b1 heat into B by air, kWh/yr | 408.5 | 409.2 | −0.17 % | ±5 % | **pass** |
| b1 B annual mean air, °C | 21.458 | 21.445 | +0.013 K | ±0.5 K | **pass** |
| b1 B hourly RMS difference | | | 0.071 K | ≤ 1.0 K | **pass** |
| b1 change in A's heating + cooling caused by the opening, kWh | +706.0 | +699.3 | +0.97 % | ±10 % | **pass** |

Case 1x, two opposing ZoneMixing at 0.1 m³/s in place of the ZoneCrossMixing: identical to the last digit (409.18 kWh
into B).

**Case 2, door 0.9 × 2.1 m, Cd 0.6, always open** (ours: Brown and Solvason; EnergyPlus: ZoneRefrigerationDoorMixing).

| gate | ours | EnergyPlus | difference | limit | |
|---|---|---|---|---|---|
| b2 EnergyPlus's hourly door flow ÷ our formula at EnergyPlus's own room temperatures (median of 5,382 hours with ΔT ≥ 0.5 K; p10 1.188, p90 1.229) | | | **1.204** | 1.105 ± 0.02 | **FAIL** (cause below) |
| b2 heat into B through the door, kWh/yr | 445.2 | 457.7 | −2.7 % | ±15 % | **pass** |
| b2 B annual mean air, °C | 21.542 | 21.558 | −0.016 K | ±0.5 K | **pass** |
| recorded: change in A's heating + cooling, kWh | +738.6 | +763.3 | −3.2 % | — | |

**Why the formula gate fails (Rule 13).** The brief's prediction (EnergyPlus/ours = 0.221·3/Cd·F = 1.105 at Cd 0.6)
left out EnergyPlus's doorway flow factor F_Flow: Engineering Reference eq. 8.28 has
Q̇ = Q̇_full · schedule · F_Flow · (1 − F_protection), and the source (v25.2.0 `ZoneEquipmentManager.cc`,
`CalcAirFlowSimple`, refrigeration door mixing) sets F_Flow = 1.1, or 0.8 when the rooms differ by more than 11 K
(ASHRAE refrigeration practice). With it the predicted ratio is 1.105 × 1.1 × F (F ≈ 0.997) ≈ 1.21; measured 1.204.
EnergyPlus's reported mass flow is 1.098 × its documented formula without F_Flow (0.998 × with it), so EnergyPlus does
exactly what its source says. The gate as written is recorded as failed, not moved; the measured formula difference is
**EnergyPlus moves about 20 % more air than NZA Sim's door at Cd 0.6 and the same ΔT** (10 % from 0.221 vs Cd/3 = 0.2, 10 %
from F_Flow). In heat the difference is smaller (−2.7 %), because more air narrows the rooms' difference. NZA Sim keeps
Brown and Solvason with a stated Cd (CIBSE AM10); nothing was tuned toward EnergyPlus.

## Review fix M2: a transfer drawn by an extract fan (case 3, gates b3 written before running)

B has an extract fan of 100 l/s, always on. Case 3₀: the fan alone. Case 3: plus a transfer of 60 l/s A→B drawn by
the fan (`balance: 'receiver_extract'`): ours moves 60 l/s of the fan's make-up air from B to A (its own breakdown
lines); EnergyPlus from the translator: ZoneMixing A→B, B's exhaust ZoneVentilation reduced to 40 l/s, A given
ZoneInfiltration "transfer make-up" 60 l/s. 0 severe errors.

| gate | ours | EnergyPlus | difference | limit | |
|---|---|---|---|---|---|
| b3 heat into B by the transfer, kWh/yr | 1,686.3 | 1,647.4 | +2.4 % | ±5 % | **pass** |
| b3 B annual mean air, °C | | | +0.039 K | ±0.5 K | **pass** |
| b3 B hourly RMS difference | | | 0.074 K | ≤ 1.0 K | **pass** |
| b3 change in A's heating + cooling caused by the transfer, kWh | +4,106.7 | +4,125.4 | −0.45 % | ±10 % | **pass** |

Ours, the building's air lines: A's make-up air −5,530.5 kWh, B's +3,844.3 (its fan draws 60 l/s less from outdoors),
the transfer into B +1,686.3; sum 2 × 10⁻¹¹ kWh. Before the fix the transfer's +1,686 kWh had no line paying for it.
The +2.4 % on the transfer's heat: ours carries it at the fans' ρ·c_p (ENGINE_CONSTANTS, scaled to outdoor air as the
ventilation is) so it balances the make-up air exactly; EnergyPlus's ZoneMixing takes the air at the two rooms' mean
density.

## Example: the extended school (London St James's Park, app options)

One door 0.9 × 2.1 m, Cd 0.6, between every pair of rooms on one floor sharing a partition (31 doors), open 08:00–18:00
on weekdays, shut otherwise (a stated schedule; the example itself states no doors). Heat carried by air between rooms:
10.7 MWh/yr gross.

| | heating kWh | cooling kWh |
|---|---|---|
| NZA Sim, doors shut | 32,148 | 17,960 |
| NZA Sim, doors open in hours | 28,987 (−9.8 %) | 15,453 (−14.0 %) |
| EnergyPlus, doors shut | 30,101 | 17,805 |
| EnergyPlus, doors open in hours | 26,967 (−10.4 %) | 15,293 (−14.1 %) |

The change the doors make agrees to within 1 % of the building's demand between the two engines.
