# Brief 137: daylight-linked lighting

**Decision.** Linzie Brown, 4 Dec 2026 (overnight capability list, second wave, item H): "daylight-linked lighting".
Today a lit room draws lux ÷ 100 × efficacy (Brief 112, `thermal/engine/lighting.ts`) on its profile whatever the
daylight. This brief lets a lighting system dim to the daylight in each room, hour by hour, and reduces both the
lighting electricity and the lighting heat gain with the same hourly fraction, so heating and cooling respond.

## Scope (Rule 10)

**Modules.**
- *Building* (geometry the daylight needs): an optional `zones[i].daylight` stating the room's window wall (the glazing
  surfaces that light it), the room depth, sill and head heights, working plane, obstruction angle, inside surface
  reflectances, ground reflectance, the glass's visible transmittance (stated, or from the glazing's g with a stated
  light-to-solar-gain ratio), a maintenance factor for dirt, and the reference points (distance from the window wall,
  share of the lighting each controls), as EnergyPlus's Daylighting:ReferencePoint takes them.
- *Systems* (CLAUDE.md: "daylight dimming is Systems because it requires a control system"): an optional
  `system_groups[i].daylight_control` on a lighting system: none / on-off / continuous / continuous-off / stepped, the
  illuminance setpoint (stated lux, or the space's own lux), minimum input power fraction and minimum light output
  fraction (continuous kinds), number of steps (stepped), as EnergyPlus's Daylighting:Controls fields. And an optional
  `system_groups[i].occupancy_factor_fo`: EN 15193-1's occupancy dependency factor F_O, stated, applied on top.
- *Operation* is untouched: the lighting profile still says when lights are wanted.

**Not in scope.** Glare, blinds and their control, direct sun on the reference point, light reflected by exterior
obstructions, rooflights, more than one window wall per room, the angular dependence of the glass's light
transmittance, DElight. Each is a stated limit of the method below, not a silent drop.

**Backwards compatible.** All new fields are optional (no SCHEMA_VERSION bump). A document without them gives exactly
today's numbers (regression test).

## Method (stated, `thermal/engine/daylight.ts`)

Hourly split-flux daylight at reference points in a side-lit room, after BRE / CIBSE (Hopkinson, Longmore and
Petherbridge 1954; Lynes 1968; CIBSE LG10 / BRE Digest 310 for the average internally reflected component), with the
same split-flux balance EnergyPlus uses for its internally reflected component (Engineering Reference 25.2, 7.2.8):

1. **Sky component** at each reference point: the CIE standard overcast sky (L(θ) = L_z (1 + 2 sin θ)/3) integrated
   over the window band (glass area of the window wall spread as one horizontal band between sill and head, centred on
   the room, reference points on the room's centre line), × VT × maintenance factor, as a fraction SC of the unobstructed
   horizontal illuminance. The hour's value is SC × the weather file's diffuse horizontal illuminance (EPW field 20).
   Sky below the obstruction angle (an infinitely long obstruction parallel to the facade) is blocked; the obstruction
   reflects nothing (EnergyPlus's default too).
2. **Internally reflected component** (uniform in the room): E_r = (Φ_FW ρ_FW + Φ_CW ρ_CW) / (A (1 − ρ)), with the
   downward flux Φ_FW = τ A_g (E_v,sky + E_v,sun), the upward flux Φ_CW = τ A_g ρ_g E_gh / 2, τ = VT × maintenance;
   E_v,sky the vertical illuminance of the CIE overcast sky above the obstruction scaled to the hour's diffuse
   illuminance (39.6 % of it unobstructed); E_v,sun the direct normal illuminance (field 19) × cos(incidence) when the
   sun is in front of the window and above the obstruction. The glass is counted in A and ρ at EnergyPlus's simple
   glazing back visible reflectance for its VT (Eng. Ref. eq. 7.148).
3. **Control** per reference point, EnergyPlus's equations 7.80 to 7.83: f_L = max(0, (E_set − E)/E_set);
   continuous, continuous-off, stepped (on-off = one step); the zone multiplier Σ f_P f_Z + (1 − Σ f_Z).
4. The multiplier (× F_O when stated) multiplies the lighting profile's electricity each hour in `gains.ts`, before the
   gain fraction, so the heat gain and the electricity use the one fraction (Rule 11). The undimmed electricity is kept
   alongside so the saving is a displayed line (Rule 9).

**Limits, stated where the result is shown.** Overcast-sky distribution for every hour (clear-sky luminance near the
sun is not modelled); no direct sun on the reference point; normal-incidence VT for every angle; split-flux assumes a
near-cubic room (EnergyPlus warns of depth > 3 × height).

## Referee spec (written before either program is run)

Spec file: `validation/energyplus/137_daylight_spec.json`. Room 6 m wide × 6 m deep × 3 m high on Chicago O'Hare TMY3
(the committed EPW). One window band 4.8 m × 1.5 m (sill 0.9, head 2.4), glass only, U 1.6, SHGC 0.4, VT 0.6.
Reflectances floor 0.2, walls 0.5, ceiling 0.7, ground 0.2. No obstruction, maintenance factor 1. Two reference points
on the centre line at 0.8 m: 2.0 m from the window (controls 0.5) and 4.5 m (0.5). Setpoint 500 lux. Lighting 10 W/m²,
weekdays 08:00–18:00. Window facing south and facing north. Controls: continuous (min power 0.3, min light 0.2),
continuous-off (same), stepped 3 steps, on-off.

**(a) Hand calculation** (`daylight.test.ts`, numbers recorded in `docs/audit/137/referee.md`):
- a1: unobstructed vertical sky component of the CIE overcast sky = 39.6 % (BRE BR 209's maximum VSC); gate ± 0.2 points.
- a2: sky component of a rectangle under a *uniform* sky by the integrator vs the closed form
  SC = (1/2π)[atan(x) − atan(x/√(1+y²))/√(1+y²)]; gate ± 0.5 % relative.
- a3: CIE overcast sky component at the two reference points vs a semi-analytic integral (inner integral in closed
  form); gate ± 0.5 % relative.
- a4: average internally reflected component under the overcast sky vs BRE's formula
  IRC = τ W (C R_fw + 5 R_cw) / (A (1 − R)), C = 39 at no obstruction, with the ground at 0.1 (BRE's assumption); gate ± 3 %.

**(b) EnergyPlus 25.2** (`validation/energyplus/137_daylight_referee.py`, Daylighting:Controls SplitFlux, the same room,
windows, VT, setpoints, fractions and dimming curve; results `docs/audit/137/energyplus.json`):
- b1: annual lighting electricity with continuous dimming, each orientation, within ± 15 %.
- b2: annual lighting electricity, stepped, continuous-off and on-off, each orientation, within ± 20 %.
- b3: the annual saving fraction (1 − dimmed / undimmed), continuous, each orientation, within ± 0.10 absolute.
- b4: hourly zone lighting power multiplier on 15 Jan, 10 Apr, 21 Jun, 15 Oct (weekdays, lit hours), continuous,
  each orientation: mean absolute difference ≤ 0.15.
- Reported, not gated: hourly reference point illuminance on those days; the weather file's illuminance against
  EnergyPlus's own exterior illuminance (Perez efficacy from irradiance).

A gate that fails is recorded with its magnitude and cause; no coefficient is adjusted to meet it.

## Parts

1. This brief and the spec (committed first).
2. `daylight.ts`, schema fields, `epw.ts` illuminance fields, `gains.ts` applies the multiplier; regression test.
3. Systems result `daylight` lines, seam summary, Results panel label "daylight dimming, <method>" and the saving line.
4. Referee: hand calc test, EnergyPlus script and comparison test, `docs/audit/137/referee.md`, STATUS.md.

## Outcome (4 Dec 2026, after the runs; the gates above are unchanged)

- (a) a1 to a4 pass. a4 is +1.3 %, BRE's rounded C. The worked daylight factor at the reference points is 5.24 % and 1.67 %.
- (b) b1, b3 and b4 pass for both orientations: continuous +2.0 % south and −3.6 % north; saving fraction within
  0.015; hourly multiplier mean difference 0.015 and 0.018. b2 passes for 5 of 6 cases.
- **Recorded miss:** south on-off is +21.0 % against ± 20 %. The cause is EnergyPlus's sky. It blends bright overcast hours toward
  its sun-dependent intermediate sky (Eng. Ref. eq. 7.62). On dim overcast hours the two programs give the same daylight
  factor. Details: `docs/audit/137/referee.md`.
- Example: on the extended school (London St James's Park TMYx), with stated example daylight geometry and continuous
  dimming on the original building's lighting system, that system's lighting falls from 6,435 to 2,884 kWh a year. Heating
  demand goes up 1.0 % and cooling demand 0.6 %, and the EUI goes from 90.7 to 90.0 kWh/m². The cooling rise is because the example also
  removes the plans' fixed 0.6 daylight cut, which the run refuses alongside dimming. Data:
  `docs/audit/137/example_extended_school.json`, `scripts/137_daylight_example.mts`.
- Not done: EnergyPlus's own Daylighting:Controls in "Run in EnergyPlus". The translator carries NZA Sim's dimmed lighting, and
  says so in its notes, because the model does not hold window positions. The other items not done are a UI editor for the new
  fields (they are set in the document; the results show them), VT from U and SHGC (EnergyPlus's VT = T_sol when not stated), and
  the clear-sky luminance distribution.
