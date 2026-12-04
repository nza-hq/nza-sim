# Brief 133: ground floors by ISO 13370

**Decision.** Linzie, 4 Dec 2026 (overnight capability build): "a hard think about calculation capabilities NZA Sim lacks,
and build them overnight". This one is the ground. The coordinator's brief: build ISO 13370 heat transfer via the
ground (slab first, then suspended floors, then basements, labelling what is not done), carry it into the hourly run,
the instant monthly estimate and the EnergyPlus translation, show its label where the floor's U is shown, and referee it
twice: a hand calculation from the standard and EnergyPlus's own two-dimensional ground model (Foundation:Kiva).

## Today

A surface facing the ground sees one constant temperature, the weather file's annual mean dry bulb, all year
(`engine/model.ts groundTemperature`, `building.site.ground.method 'annual_mean_outdoor'`, the only method). Its U is
its layers alone. That leaves out:
- the soil's own resistance, which grows with the floor's size (B'). A large school slab loses far less than its layer U says;
- the edge, where most of the heat goes, so small floors lose more per m² than large ones;
- edge insulation;
- the ground's seasonal lag behind the outdoor air (about a month);
- suspended floors with a ventilated void, and basements.

The school example's remaining heating gap against EnergyPlus named the ground as one suspect (5–12 %).

## What is built

`building.site.ground` gains a second method, `{ method: 'iso13370', ... }` (optional, no schema bump; every existing
document keeps `annual_mean_outdoor` and today's numbers exactly).

**New engine file `thermal/engine/ground.ts`** (ISO 13370:2017; clause numbers as in the 2017 edition's contents):
- 7.1 slab on ground: B' = A / (0.5 P); d_t = w + λ (R_si + R_f + R_se); U = 2λ/(πB' + d_t) · ln(πB'/d_t + 1) when
  d_t < B', else U = λ/(0.457 B' + d_t). R_si 0.17, R_se 0.04 (6.4.3).
- Annex D edge insulation, horizontal or vertical: ΔΨ = −λ/π [ln(D'/d_t + 1) − ln(D'/(d_t + d') + 1)], D' = D
  (horizontal) or 2D (vertical), d' = λ (R_n − d_n/λ). U = U₀ + 2ΔΨ/B'.
- 6.4.1 / Table 7 soil: clay or silt λ 1.5, ρc 3.0 MJ/m³K; sand or gravel 2.0, 2.0; homogeneous rock 3.5, 2.0; or a
  stated λ and ρc. Labelled with its source.
- 7.2 suspended floor (ventilated underfloor space): U = 1/(1/U_f + 1/(U_g + U_x)), U_g the slab formula on the
  void's floor (d_g = w + λ(R_si + R_g + R_se)), U_x = 2 h U_w / B' + 1450 ε v f_w / B'.
- 7.3 heated basement and 7.4/7.5 unheated or partly heated basements: **not built**, refused by name.
- Annex H periodic coefficients and Annex C monthly heat flow (slab; and the suspended floor's ground part):
  δ = √(3.15·10⁷ λ / (π ρc)); H_pe = 0.37 P λ ln(δ/d_t + 1) (with edge insulation, its D-weighted form);
  β = 1.5 − 0.42 ln(δ/(d_t + 1)) months; Φ_m = H_g (θ̄_i − θ̄_e) + H_pe θ̂_e cos(2π(m − τ − β)/12), written so the heat
  flow lags the outdoor temperature by β months (τ the coldest month). The internal amplitude θ̂_i is taken as zero
  (constant internal temperature), so H_pi drops out; it is reported, not used.
- The perimeter P: the exposed edge of all ground-floor rooms together, worked out from their floor polygons (an edge
  shared with another ground-floor room is not exposed). A party wall with another building cannot be seen from the
  geometry, so the document may state `exposed_perimeter_m` instead; the result says which.
- B' is the whole building's (A all its ground floors, P its exposed perimeter), as 6.7.1 takes it; each floor gets the
  U from its own d_t with that B'. Annex E (edge and central regions per room) is not built: every room's floor has the
  building's per-m² U. Labelled.

**Hourly run: Annex F, the virtual layer.** Each ground floor becomes an equivalent construction: its own layers, 0.5 m
of the soil (its mass in the network) and a massless virtual layer R_vi = 1/U − R_si − R_f − 0.5/λ, so its steady U is
ISO 13370's U. Its outer face sits at a virtual ground temperature for each month,
θ_vi,m = θ̄_i − Φ_m / H_g = θ̄_e − (H_pe/H_g) θ̂_e cos(2π(m − τ − β)/12), so the floor's monthly heat flow is ISO 13370's
(θ̄_i cancels with θ̂_i = 0). This is the method ISO 13370 itself gives dynamic programmes, and the one ISO 52016-1
uses for its ground floor; EnergyPlus's own F-factor method is the same idea (an equivalent construction against a
monthly ground temperature). If R_vi would be below zero (a small, poorly insulated slab), the soil layer is made
thinner until R_vi is zero, and the result says so.

**Instant monthly estimate** (`monthly.ts`): the ground line takes U·A from the same element and θ_vi,m for its month.
One small edit.

**EnergyPlus translation.** Each ISO 13370 ground floor is written with the same equivalent construction (virtual
layer as Material:NoMass, 0.5 m soil, the floor's layers) and an outside boundary of OtherSideCoefficients with a
zero film coefficient and a monthly temperature schedule, θ_vi,m: EnergyPlus holds the outer face at θ_vi,m, as the
run does. `annual_mean_outdoor` stays on Site:GroundTemperature:BuildingSurface as today.

**Design heat loss** (Brief 117) takes the ISO 13370 U·A against the annual mean outdoor temperature (θ_vi's annual
mean), as BS EN 12831-1 does with ISO 13370's U; the further EN 12831 factors stay not used, as before.

**Labels.** The run's result carries one `ground` block (Rule 11): method, B', P and its source, soil and its source,
and per floor the layer U, the ISO 13370 U, H_g, H_pe, β and the twelve θ_vi. The results panel and the design heat loss
show "ISO 13370, B' = 12.3 m, clay or silt (Table 7)" and the floor's effective U where the floor is shown.

## Referee (written before any result was seen)

**(a) Hand calculation.** In `__tests__/brief133_ground.test.ts`, each number worked by hand in the test from the
formulas above, written out separately from `ground.ts`:
1. Slab 20 × 10 m (A 200, P 60, B' 6.667 m), w 0.3 m, clay (λ 1.5), R_f 0.1 (uninsulated): d_t < B' branch.
2. The same slab with R_f 5.0 (about 180 mm of PIR; R_f 3.0 as first written still falls in the d_t < B' branch for this slab): d_t ≥ B' branch.
3. School-sized slab 60 × 40 m with R_f 1.0 and 1 m of horizontal edge insulation R_n 1.0, 50 mm.
4. Periodic: δ, H_pe, β and January's Φ_m for case 1 with a stated θ̄_e 10, θ̂_e 6, τ 1.
5. Suspended floor: h 0.3 m, U_w 1.5, ε 0.003 m²/m, v 4 m/s, f_w 0.05, U_f 1.0.
Gate: ground.ts equals the hand calculation to 1e-9 (relative). **Exact.**

**(a2) Consistency.** The hourly run of a one-zone box with adiabatic walls and roof, held at 20 °C, floor 20 × 10 m:
the floor's annual heat loss within 2 % of ISO 13370's monthly sum Σ Φ_m·t_m (the virtual layer carries the method).

**(a3) Translation.** The same box in EnergyPlus with the translator's equivalent construction and the monthly
OtherSideCoefficients temperature: annual floor heat loss within 3 % of the hourly run's.

**(b) EnergyPlus Foundation:Kiva** (its own 2-D finite-volume ground heat transfer, driven by the same weather file,
London St James's Park TMYx) for the same slab, soil (clay λ 1.5, ρc 3.0 MJ/m³K), exposed perimeter and floor
construction, zone held at 20 °C, walls and roof adiabatic, read as the floor's inside face conduction:
- cases: small slab 20 × 10 m uninsulated and with 100 mm insulation; large slab 60 × 40 m with 100 mm insulation.
- Gate 1: annual floor heat loss, ISO 13370 (as run) within 10 % of Kiva, each case.
- Gate 2: the month of the largest floor loss within one month of Kiva's.
- Recorded, no gate: each month's loss, and the monthly differences.
- Gate 3 (one zone's heating): the small uninsulated box with ordinary outside walls and roof, heated to 20 °C:
  heating with ISO 13370 is closer to the same box with Kiva than heating with `annual_mean_outdoor` is.

If ISO 13370 and Kiva differ, the difference is quantified and its cause looked for (Rule 13); nothing is tuned.

## Not done (labelled)

- Heated, unheated and partly heated basements (ISO 13370 7.3–7.5): refused by name.
- Annex E's edge and central regions per room: every ground floor carries the building's per-m² U.
- The internal temperature's annual swing (H_pi): taken as constant; H_pi is reported, not used.
- Ground water (6.6.4) and the wall/floor junction's own Ψ (that stays thermal bridging's, ISO 14683, Brief 107).
- The suspended floor's periodic part: its virtual ground temperature is the annual mean outdoor temperature all year,
  labelled in `not_modelled` and in the run's ground note.
- The suspended floor in the app: the Geometry page offers slab on ground only; a suspended floor can be set only in
  the document (`building.site.ground.floor_type: 'suspended'`).

## Review follow-up (PR #94)

M3: H_pi corrected to A·λ/d_t·√(2/((1+δ/d_t)²+1)) (reported only, no number moves). H2: checked against EURAC
pybuildingenergy 2.4.0's own expressions (`docs/audit/133/pbe_crosscheck.py`), and the Kiva gap probed one layer
deeper (`scripts/133_kiva_probe.mts`). L4 and M4 recorded. Results in `docs/audit/133/referee.md`, "Review follow-up".
The gates above are unchanged.
