# Brief 133 referee report: ground floors by ISO 13370

Gates were written in `docs/briefs/active/133_ground-iso13370.md` and committed (d45d1a5) before any result was run.
Numbers: `docs/audit/133/referee.json` (scripts/133_ground_referee.mts) and `docs/audit/133/examples.json`
(scripts/133_example_ground.mts), EnergyPlus 25.2, London St James's Park TMYx (sha256 0f082af3…, mean 12.18 °C,
amplitude 6.45 K, coldest month February). The EPW is not committed.

## Summary

| Gate | Result |
|---|---|
| (a) hand calculation exact (1e-9) | **PASS**, 5 cases (test `brief133_ground.test.ts`, independent Python `hand_calc.py`) |
| (a2) hourly floor loss within 2 % of ISO 13370's Σ Φ_m t_m | **FAIL**: −6.0 % to −13.4 % (cause below) |
| (a3) EnergyPlus with the translated floor within 3 % of the hourly run | **3 of 4 PASS**: +2.7, **+3.5 (fail)**, +1.7, +2.6 % |
| (b) Gate 1: annual floor loss within 10 % of Kiva | **FAIL** in every case (+80 % to +239 % against Kiva's own ground surface) |
| (b) Gate 2: month of largest loss within one month of Kiva's | **FAIL**: ISO March, Kiva January (December with its default deep ground) |
| (b) Gate 3: one zone's heating closer to Kiva with ISO 13370 than with today's | **PASS** (16,566 vs Kiva 14,514 kWh; today's 37,449) |

Review of PR #94 (below, "Review follow-up"): H_pi corrected (reported only, no energy number moves); ISO 13370's
steady U, H_pe and monthly flows now also equal an independent implementation (EURAC pybuildingenergy); and the large
Kiva gaps are mostly Kiva's first year not being settled: its floor loss rises every year for 12 years (L1 9,460 →
14,626 kWh), leaving L1 +15 % from ISO's hand value at year 12, still closing. The gates above stand as first run.

Nothing was tuned. The ISO 13370 method is implemented as the standard writes it and checked exactly by hand; the gap to
Kiva is a gap between ISO 13370's assumptions and Kiva's ground model, quantified below, not closed.

## (a) Hand calculation (exact)

ISO 13370:2017 formulas, worked in Python separately from ground.ts; the test compares to 1e-9 relative.

| Case | Inputs | Result |
|---|---|---|
| 1 slab 20 × 10 m, R_f 0.1 | A 200, P 60, w 0.3, λ 1.5 | B' 6.6667, d_t 0.765, U 0.462335 (d_t < B') |
| 2 same, R_f 5.0 | | d_t 8.115, U 0.134389 (d_t ≥ B') |
| 3 60 × 40 m, R_f 1.0, 1 m horizontal edge R_n 1.0, 50 mm | | B' 24, d_t 2.115, U₀ 0.139385, d' 1.45, ΔΨ −0.066807, U 0.133818, H_pe 70.765 |
| 4 periodic, case 1 | ρc 3.0 MJ/m³K, θ̄_e 10, θ̂_e 6, τ 1, θ_i 20 | δ 2.2391 m, H_pi 136.862 (was 113.237, review M3), H_pe 45.549, α 1.024, β 1.400 months, Φ_Jan 1,127.76 W, θ_vi,Jan 7.8036 °C |
| 5 suspended | h 0.3, U_w 1.5, ε 0.003, v 4, f_w 0.05, U_f 1.0 | d_g 0.615, U_g 0.494958, U_x 0.2655, U 0.431966 |

(Case 2 was first written with R_f 3.0; for this slab that still falls in the d_t < B' branch, so the brief was
corrected to R_f 5.0 before the test was run.) The monthly estimate's floor line equals Σ_m U·A (20 − θ_vi,m) t_m =
ISO 13370's Σ Φ_m t_m to 1e-9 (test).

## The cases (b)

One room, 3 m high, held at 20 °C, ideal convective loads. `near_adiabatic`: walls and roof with 2 m of insulation and
no sun, no air change, so the floor is the room's only real path. Floor: 150 mm concrete + 50 mm screed (uninsulated,
layer U 3.12) or with 100 mm of insulation (layer U 0.315). Soil clay or silt, λ 1.5, ρc 3.0 MJ/m³K; w 0.3 m.

Floor heat loss over the year, kWh (positive = lost to the ground):

| Case | ISO hand | NZA ISO | EP ISO | Kiva (dry ground) | Kiva (its default deep ground) | Kiva, grade at air (diagnostic) | NZA today's | EP today's |
|---|---|---|---|---|---|---|---|---|
| S0 20 × 10 uninsulated, B' 6.7 | 6,125 | 5,416 | 5,560 | 1,745 | 11,239 | 4,106 | 28,705 | 30,731 |
| S1 20 × 10, 100 mm | 2,560 | 2,336 | 2,417 | 1,137 | 3,241 | 2,219 | 3,905 | 3,947 |
| L1 60 × 40, 100 mm, B' 24 | 16,851 | 15,840 | 16,116 | 8,798 | 37,351 | 9,460 | 45,983 | 46,576 |
| Z0 S0 with ordinary walls/roof | 6,125 | 5,303 | 5,442 | 1,566 | 10,945 | 3,862 | 28,440 | 30,491 |

Zone heating, kWh: Z0 NZA ISO 16,566, NZA today's 37,449, EP ISO 16,618, Kiva dry 14,514, Kiva default 21,385, EP
today's 39,233. ISO 13370 cuts this small uninsulated room's heating by 56 %; every Kiva configuration agrees it is far
below today's method (Gate 3 passes against each).

Monthly floor loss, kWh (S0):

| | J | F | M | A | M | J | J | A | S | O | N | D |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ISO hand | 583 | 609 | 724 | 696 | 661 | 548 | 459 | 368 | 308 | 323 | 369 | 476 |
| EP ISO | 525 | 528 | 645 | 636 | 618 | 525 | 444 | 356 | 288 | 286 | 311 | 398 |
| Kiva dry | 652 | 617 | 565 | 392 | 103 | −211 | −325 | −306 | −215 | −53 | 161 | 367 |
| Kiva grade at air | 342 | 402 | 469 | 431 | 388 | 314 | 281 | 239 | 223 | 266 | 337 | 414 |

The other cases' months are in referee.json.

## Causes (Rule 13), with magnitudes

**Kiva against ISO 13370 is dominated by what each assumes at the ground's surface and at depth**, and Kiva alone
spans a factor of six on the same slab:
- *Deep ground.* Kiva's default (Autoselect) estimated a water table for London and held the ground at 1.1 m below grade
  at a constant temperature (its warning: autocalculated depth 0.511 m, reset to 1.1 m). That roughly doubles the loss
  (S0 11,239; L1 37,351, near today's 1-D method). ISO 13370 assumes dry semi-infinite ground (ground water is its
  separate 6.6.4 correction, not built). "Kiva (dry ground)" is ZeroFlux at 40 m, the like-for-like.
- *Sun on the grade.* Kiva's grade absorbs 0.9 of the sun and has no evaporation, so in London the ground around a small
  slab is warmer than the room from June to October (S0's floor gains heat from the ground those months, −1,110 kWh in
  total). ISO 13370 takes the ground's surface at the outdoor air (R_se 0.04). With Kiva's grade given no sun and no
  long-wave (diagnostic, not a gate), S1 is within 5.3 % of the run, S0 +32 %, L1 +67 %; that grade then has only
  Kiva's still-air convection, a larger surface resistance than ISO's, so it is not ISO's boundary either.
- *Phase.* ISO's monthly loss peaks in March (February coldest, β 1.4 to 1.9 months). Kiva's peaks in January (dry) or
  December (default): its grade follows the sun and air directly, and its floor edge reacts within weeks.
- *Referee set-up fixed during the work:* Kiva's footing wall was first 0.3 m of insulation, which acts as vertical edge
  insulation the ISO case does not have, and Kiva capped the exposed perimeter at the translator's square floor (56.6 m
  instead of 60). Both were referee errors; the wall is now 0.3 m of the same soil (ISO counts w as ground in d_t), the
  slab at grade, the floor W × D. The first runs (insulated wall, square floor) gave Kiva dry 1,885 / 1,373 / 11,855 kWh.

**(a2) The run against ISO's own sum (−6 % to −13 %).** The run's floor loses less than ISO 13370's hand figure because
the room is heated by warm air only and its walls are near-adiabatic: the floor's inside face sits below the air, so
the effective inside resistance is larger than ISO's R_si 0.17. The same happens with today's method in this box (S0:
28,705 kWh run against 42,700 by U·A·Δθ, −33 %), and in EnergyPlus (EP ISO is within 3 % of the run). It is the room's
inside heat balance, not the ground method; it was not further decomposed (the start-up transient below is a second,
smaller layer).

**Start-up.** Annex F's 0.5 m of soil behind a large virtual resistance settles over weeks to months (L1: τ ≈ 111
days). Started at room temperature, EP ISO's L1 lost −57 kWh in January and 13,244 kWh over the year (−16 % against
the run). Fixes, both in this brief: the run starts each ISO floor on its steady line from the ground to the room
(ground.ts groundStartProfile), and the translator repeats EnergyPlus's first day for 2.3 τ (25 to 365 days; L1 256
days, S1 80). After: a3 +1.7 % to +3.5 %; S1's +3.5 % is the one miss of the 3 % gate (its January: run starts settled,
EnergyPlus still 10 % low).

## Effect on the examples (London TMYx, the app's run and EnergyPlus)

| | Heating today's | Heating ISO 13370 | Floor loss today's → ISO | Run vs EnergyPlus (same method) |
|---|---|---|---|---|
| Extended school, 1,360 m² on ground, B' 13.1 m | 32,148 kWh | 28,617 kWh (−11.0 %) | 31,748 → 15,722 kWh, U 0.31–0.33 → 0.14–0.15 | +6.8 % → +6.3 % |
| Community centre, 684 m², B' 10.4 m | 16,281 kWh | 14,903 kWh (−8.5 %) | 11,246 → 7,096 kWh, U 0.15 → 0.10 | +7.5 % → +7.8 % |

With both tiers on the same ground method the school's remaining gap to EnergyPlus barely moves (+6.8 % → +6.3 %): the
ground was not the source of that gap. What ISO 13370 changes is both tiers' heating, by 9–11 % on these buildings.

## Review follow-up (PR #94 review, items M3, H2, L4, M4)

**M3, H_pi.** ground.ts had H_pi = A·λ/δ·√(2/((1+d_t/δ)²+1)). The independent source, EURAC pybuildingenergy 2.4.0
(BSD-3-Clause; `pybuildingenergy/source/utils.py` lines 4528–4540 of the wheel), has H_pi = A·λ/d_t·√(2/((1+δ/d_t)²+1)).
That form has the right limits: for a thin floor (d_t → 0) it tends to A·λ√2/δ, the admittance of semi-infinite ground;
for a thick one (d_t ≫ δ) to A·λ/d_t, its steady conductance. The old form gave A·λ/δ and A·λ√2/d_t, wrong at both
ends. Fixed in ground.ts and hand_calc.py; case 4 is now H_pi 136.862 W/K (was 113.237). H_pi is reported, not used
(the room is held at a constant temperature, θ̂_i = 0), so no energy number in this report or the examples moves:
the regression literals and all other test literals are unchanged.

**H2a, an independent implementation.** `docs/audit/133/pbe_crosscheck.py` (run `python3 -I`) copies
pybuildingenergy's own expressions for U (slab, both branches), H_pi, H_pe, the monthly flow and the virtual ground
temperature, and runs them on the hand cases. With the same inputs they equal ground.ts to the last printed digit (the
test `H2: … equal an independent implementation` checks U for cases 1 and 2 and H_pi, H_pe and all twelve Φ_m and θ_vi,m
of case 4, to 1e-6): U 0.4623352054015181 and 0.13438853217858743, H_pe 45.549188049719206, Φ_Jan 1,127.7606 W,
θ_vi,Jan 7.803648 °C. Its virtual temperature, θ_i − (Φ_m − PΨ(θ̄_i − θ̄_e))/(A U), is ours with Ψ = 0. Where
pybuildingenergy differs, it is its own simplification, recorded and not adopted:
- it fixes δ = 3.2 m and the lag at 1 month (ISO Annex H works them out: δ 2.239 m and β 1.400 months for clay);
- its d_t = w + λ(R_f + R_se) leaves out R_si (ISO 6.7.2 includes it): case 1's U would be 0.5229, not 0.4623;
- its amplitude is the mean of each month's (max − min)/2, not half the range of the monthly means.
The ISO 13370 text itself was not available; no Annex worked example was found to check against.

**H2b, one layer deeper into the Kiva gap.** `scripts/133_kiva_probe.mts` changes one thing at a time from the
"grade at air" Kiva case (ZeroFlux at 40 m, far field 40 m, no sun or long-wave on the grade). Results in
`kiva_probe.json` and `kiva_probe_long.json`. Annual floor loss, kWh:

| | L1 60 × 40, 100 mm | L0 60 × 40, bare | S0 20 × 10, bare | S1 20 × 10, 100 mm |
|---|---|---|---|---|
| ISO 13370 hand | 16,851 | 29,102 | 6,125 | 2,560 |
| Kiva first year (as refereed) | 9,460 (+78 %) | 15,617 (+86 %) | 4,106 (+49 %) | 2,219 (+15 %) |
| far field 100 m | 9,500 | | | |
| deep ground 100 m | 9,477 | | | |
| far field and deep ground 100 m | 9,558 | 15,790 | 4,112 | 2,221 |
| insulation under the concrete instead of over it | 11,654 | | | |
| third year of a 3-year run | 11,812 | 19,674 | 4,842 | 2,626 |
| twelfth year of a 12-year run | 14,626 (+15.2 %) | 23,028 (+26.4 %) | 5,345 (+14.6 %) | 2,924 (−12.4 %) |

(% = hand against Kiva.) Year by year (L1): 9,460, 10,950, 11,812, 12,427, 12,900, 13,279, 13,593, 13,859, 14,088,
14,288, 14,466, 14,626; still rising 1.1 % a year at year 12. Findings:
- Domain size is not it: a far field and deep boundary of 100 m instead of 40 m move L1 by 1 %.
- Kiva's start is most of it. Kiva's first year, which the referee used, is far from the settled yearly cycle ISO 13370
  describes: every case's floor loss grows every year, the large slabs most (L1 +55 % from year 1 to 12, L0 +47 %, S0
  +30 %, S1 +32 %). That fits the time a 12 m half-width takes to settle in clay (B'²/4 over its diffusivity, about 9
  years). How Kiva sets its starting ground temperatures was not examined.
- Insulation placement moves L1's first year by +23 %. That is the first year's storage in the 150 mm concrete, not a
  steady effect; it was not run for 12 years.
- What remains at year 12 is L1 +15 %, S0 +15 %, L0 +26 %, S1 −12 %, the larger slabs still closing. Whether Kiva's
  settled value meets ISO 13370 is **open**: it would take a longer run, or Kiva's own initialisation options, which
  were not tried. The remaining gap is not explained, and nothing was changed to close it.
- Kiva's peak month (grade at air) is March in every case, in year 1 and in year 12, the same as ISO 13370's.
- The gates in the summary stand as first run: they were set against Kiva's first year with sun on the grade, and
  were not re-scored against these runs.

**L4, the peak month in the hourly run.** ISO 13370's monthly loss and Kiva (grade at air) peak in March. EnergyPlus
with the translated floor peaks in May for the insulated slabs (S1, L1) and for Z0, March for S0. Annex F's 0.5 m of
soil between the virtual layer and the slab adds its own lag to the month the virtual temperature already lags by β.
The hourly run carries the same construction (its months were not tabulated here). The annual figure is right (a2/a3 above); the floor's monthly
shape for an insulated slab is about two months late. Recorded, not changed: the 0.5 m layer is Annex F's.

**M4, suspended floor.** The suspended floor's virtual ground temperature is the annual mean outdoor temperature all
year (steady part only). It is in `not_modelled`, and the run's ground note now says so in words ("a ground held at the
annual mean outdoor temperature, … °C, all year (suspended floor: steady part only)"), tested. The suspended floor can
be set only in the document; the app's Geometry page offers slab on ground only (stated in the brief).
