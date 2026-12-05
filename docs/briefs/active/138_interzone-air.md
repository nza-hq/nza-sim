# Brief 138: air between rooms (doors, transfer grilles, open-plan links)

**Decision.** Linzie, 4 Dec 2026 00:35 (overnight capability build, second wave: "all of these are important... get it
all in there"). Item I of the capabilities plan (/mnt/project-files/nza-sim/capabilities/plan.html). The office stress
test (3–4 Dec) found that the instant-vs-hourly cooling gap is heat passing from cooled rooms to uncooled neighbours;
today that heat can only pass by conduction through partitions, because no air moves between rooms.

**Module scope (CLAUDE.md process rule 10).** Doors that open to a schedule are the Operation module's ("operable
windows and doors"); open-plan links and transfer grilles are passive openings (Building, as permanent vents are to
outside); a stated transfer flow is the air a ventilation system moves (Systems), recorded here as a flow between two
rooms only, with no fan or energy. Nothing in the Building module's envelope-only physics changes: a document with no
openings between rooms runs exactly as today.

## BEFORE DOING ANYTHING

- Read CLAUDE.md (Rules 7–11, "nothing is filled in"), the header comments of `thermal/engine/network.ts`,
  `airflow.ts`, `ventilation.ts`, `model.ts`, and `energyplus/toEnergyPlus.ts`.
- Branch `sim2/138-interzone-air` off `origin/main`; siblings tonight (F moisture, G overshading) also touch the run:
  keep edits to `network.ts`, `model.ts`, `toEnergyPlus.ts`, `schema/model.ts` small and local.

## Today

- `network.ts` couples zones only through two-faced elements (partitions, floors, ceilings). Each zone's ventilation is
  a conductance to **outdoor** air on the diagonal of the zone-air system.
- `airflow.ts` (Brief 115) works each room's openings to **outside** (cracks, vents, windows) as a pressure network of
  one room; there is no path between rooms.
- `ventilation.ts`: MVHR, MEV and natural entries are each a conductance to outdoor air in their own zone. An extract
  fan's make-up air comes from outdoors (or, under weather-driven air, through the room's own outside openings). PR #86
  found an inner room's extract air was lost in the EnergyPlus check (not yet on main; not touched here).
- EnergyPlus translation: no ZoneMixing, ZoneCrossMixing or ZoneRefrigerationDoorMixing.

## What is built

**Document (optional, no schema bump).** `interzone_air?: InterzoneOpening[]` at the top level of the document. Each:

| field | meaning |
|---|---|
| `id`, `label?` | |
| `kind` | `door`, `grille`, `open_link` (an open-plan opening), or `transfer` (a stated flow only) |
| `zone_a`, `zone_b` | the two rooms (different, both exist; same `floor` for the buoyancy kinds) |
| `width_m`, `height_m` | door and open link: the opening's clear width and height |
| `free_area_m2`, `height_m` | grille: free area and its height |
| `cd` | discharge coefficient (required for door, grille, open link; no default) |
| `open_fraction` | how far open when open, 0 to 1 (door: required; open link and grille: required, normally 1) |
| `hours_ref` | the share of each hour it is open: a schedule profile, or `'always_on'` (required) |
| `transfer` | null, or `{ from_zone, flow_ls, hours_ref }`: a stated one-way flow from `from_zone` (one of the two) to the other |

Missing inputs are refused by path; nothing is filled.

**New engine file `thermal/engine/interzone.ts`.**
- Two-way buoyancy flow through a vertical opening between two rooms at different temperatures (Brown and Solvason 1962;
  the large-opening formula of CIBSE AM10 and CIBSE Guide A ch. 4), the same volume each way:
  `Q = Cd · (W_eff / 3) · √(g · H³ · |ΔT| / T̄)` m³/s, `W_eff = W · open_fraction · s(h)` (s the hour's schedule value;
  a grille's W = free area / H), T̄ the mean of the two rooms' absolute temperatures, g = 9.80665 m/s².
- Heat carried each way: `ρ·c_p·Q·(θ_other − θ_this)`, so the net into each room is `ρ·c_p·Q·ΔT` and the two rooms'
  lines cancel. ρ·c_p is moist air's at the two rooms' mean temperature, the hour's barometric pressure and outdoor
  humidity ratio (EnergyPlus's mixing convention, Engineering Reference 8.4.1; `airflow.ts rhoAir`, `cpAir`).
- A stated transfer flow q from room A to room B: one way, the EnergyPlus ZoneMixing convention: room B gains
  `ρ·c_p·q·s_t(h)·(θ_A − θ_B)`; room A's balance is unchanged (its air leaves at its own temperature). Mass balance:
  the transfer is the air that balances a supply in A against an extract in B; the user states q as that difference.
  **Not done (labelled):** re-routing the receiving room's outdoor make-up air through the source room (the rooms'
  ventilation entries stay as stated).
- Buoyancy and a stated transfer through the same opening are added (stated simplification; EnergyPlus adds its mixing
  objects the same way).

**Hourly run (`network.ts`, minimal edit).** An optional `interzone_air` input: each step, each link's conductance
`g = ρ·c_p·Q` (W/K) from the rooms' air temperatures at the step before (Q depends on √ΔT), and the heat
`g·(θ_from − θ_to)` taken at **this** step's air temperatures inside the zone-air system, as ventilation is (the
diagonal `H_v` becomes `H_v + L`, L the links' coupling matrix). Implicit in temperature, so a large open-plan link at
a 15-minute step cannot overshoot. Each zone's closure includes the term. With no links the solver runs its code
unchanged.

**Results (Rule 9, 11).** One breakdown line per opening and zone, `term: 'interzone_air'`, `opening_id`, kWh (heat
into the zone). Per zone, `interzone_air: { method, openings: [{ id, kind, other_zone_id, mean_flow_m3_per_h,
hours_open }] }` carries the method label and flows (no kWh: the line is the one exposure). The results panel names
the line "Air from other rooms" with the method in words.

**EnergyPlus (third tier).** Doors, grilles and open links: `ZoneRefrigerationDoorMixing` (EnergyPlus's own
density-driven two-way flow, Gosney and Olama 1975), door area W·H (grille: free area), height H, schedule = open
fraction × the hour's share open, no protection. Transfers: `ZoneMixing` into the receiving room from the source, at
q with its schedule. `Cd` is not an EnergyPlus input: its formula has its own coefficient (below). Noted in `notes`.

**Formula difference (stated before any run).** EnergyPlus: `ṁ = 0.221 · A · ρ_A · F · √((1 − ρ_B/ρ_A)·g·H)`,
`F = (2 / (1 + (ρ_A/ρ_B)^(1/3)))^1.5` (ρ_A the denser). Ours in mass: `ρ · (Cd/3) · A · √(g·H·ΔT/T̄)`. With
`1 − ρ_B/ρ_A ≈ ΔT/T̄`, EnergyPlus's flow ÷ ours ≈ `0.663·F / Cd` = **1.105 at Cd 0.6** (F ≈ 0.996 at ΔT 5 K). Not
tuned: the referee runs Cd 0.6 and expects EnergyPlus to move about 10 % more air at the same ΔT.

**Not done (labelled).** The instant monthly estimate (monthly.ts is PR #86's; follow-up). Openings between floors
(stairs: refused by name for the buoyancy kinds). Wind- and fan-pressure-driven flow between rooms (EnergyPlus
AirflowNetwork). Interaction of a net transfer flow with the two-way buoyancy flow. Moisture carried (Brief 135).

## Referee (written before any result was seen)

**(a) Hand calculation** (`engine/__tests__/brief138_interzone.test.ts`, numbers worked in the test independently of
interzone.ts):
1. Door 0.9 × 2.1 m, Cd 0.6, rooms at 22 and 18 °C: Q and the heat ρ·c_p·Q·ΔT at stated ρ·c_p. Gate: 1e-12 relative.
   Grille 0.1 m² × 0.3 m high and open link 4 × 2.7 m, same ΔT: same gate.
2. Two rooms, steady (network level, outdoor 0 °C constant): room A held at 20 °C; room B free, losing H_out = 30 W/K
   to outside; the partition between them (conductance UA_p by hand) and the door. B's temperature solves
   `UA_p·(20 − θ_B) + ρc·Q(20 − θ_B)·(20 − θ_B) = H_out·θ_B` (bisection, by hand). Gate: θ_B within 1e-6 K, A's heating
   and both rooms' door lines within 1e-6 relative.
3. The same two rooms with a stated transfer 50 l/s A→B and no door: linear, solved by hand. Same gates.
4. Closure: every zone closes (≤ 1 Wh each hour) and its breakdown sums to zero, with doors and transfers.
5. Stability: an open link 6 × 2.7 m between two rooms of 30 m³ at one step an hour, one room started 10 K warmer and
   both free: the difference decays and never changes sign.
6. Regression: a document with `interzone_air` absent and with `[]` gives results identical to each other, and every
   existing thermal test passes unchanged.

**(b) EnergyPlus 25.2** (two rooms side by side, 4 × 6 m, 2.7 m high, the Brief 104 cooled-room constructions and window,
London St James's Park TMYx; room A heated 20 °C and cooled 24 °C, room B free (no setpoints); the hourly run at its
app options (quarter hours, EnergyPlus's films); EnergyPlus from the translator). Read EnergyPlus's own "Zone Mixing
Sensible Heat Gain/Loss Energy" (two-way door: "Zone Refrigeration Door Mixing" sensible terms if reported, else the
zone mixing terms) and zone mean air temperatures. Cases: 0 no opening; 1 cross mixing 100 l/s each way (ours: two
opposing transfers; EnergyPlus: the translator's two ZoneMixing, and separately one ZoneCrossMixing written by the
referee script); 2 door 0.9 × 2.1 m, Cd 0.6, always open.
- Gate b1 (case 1): annual heat into B by air, ours within 5 % of EnergyPlus's; B's annual mean air temperature within
  0.5 K; hourly RMS difference of B's air temperature ≤ 1.0 K; and the change in A's heating + cooling caused by the
  opening (case 1 − case 0) within 10 % of EnergyPlus's change.
- Gate b2 (case 2): EnergyPlus's hourly door flow ÷ our formula evaluated at EnergyPlus's own hourly room temperatures,
  median within 1.105 ± 0.02 (the formula difference, measured). Annual heat into B by the door within 15 % of
  EnergyPlus's (EnergyPlus moves ~10 % more air at a given ΔT; less than that in heat, since ΔT falls). B's annual mean
  within 0.5 K. Recorded, no gate: the change in A's heating and cooling, ours and EnergyPlus's.
- ZoneCrossMixing vs the two ZoneMixing in EnergyPlus: recorded (should agree to rounding).

If a gate fails, the cause is found and recorded with its magnitude (Rule 13); nothing is tuned.
Referee report: `docs/audit/138/referee.md`.

(The stated-transfer text above is superseded by "Review fix M2 and L12" at the end: every transfer now states its
`balance`.)

## Parts

1. This brief and the referee spec. Commit: "Brief 138: air between rooms - brief and referee spec (written before results)".
2. `interzone.ts`, schema field, `network.ts` coupling, `model.ts` wiring, results lines; hand-calc tests (a1–a6).
3. EnergyPlus translation; referee script `scripts/138_interzone_referee.mts`; `docs/audit/138/referee.md`.
4. Results panel label; STATUS.md; capability write-up `/mnt/project-files/nza-sim/capabilities/138.md`.

## Result (4 Dec 2026, after the gates above)

Full report: `docs/audit/138/referee.md`. Hand calculation a1–a6: all pass. EnergyPlus: cross mixing (b1) every gate
passes (heat into the free room −0.17 %, its mean +0.013 K, RMS 0.07 K, change in the conditioned room's load +1.0 %);
door (b2) heat −2.7 % and mean −0.016 K pass; **the formula gate fails** (EnergyPlus's flow ÷ ours 1.204, gate
1.105 ± 0.02): the prediction left out EnergyPlus's doorway flow factor F_Flow = 1.1 (0.8 above 11 K; Engineering
Reference eq. 8.28 and the v25.2.0 source). With it the prediction is 1.21. Recorded, not tuned. Existing documents run
hash-identical to main (community centre, extended school). Extended school with 31 doors open in school hours: heating
−9.8 % (EnergyPlus −10.4 %), cooling −14.0 % (EnergyPlus −14.1 %).

## Review fix M2 and L12 (4 Dec 2026, written before any result of it)

Independent review of PR #92 (M2): a one-way transfer heats the receiving room while the source room's balance does
not change, so the building gains heat no room pays for, and nothing checked that a fan moves the stated flow.

**Chosen: both a check and a labelled line, so the building's balance closes.** A check alone is not enough: the
receiving room's extract fan already takes its outdoor air at its full flow, so the transfer would still be heat from
nowhere. Each transfer now states where its air goes back to (`transfer.balance`, required, refused by path when
missing):
- `'returns'`: the same flow comes back the other way (cross mixing; EnergyPlus `ZoneCrossMixing`). The two rooms'
  lines cancel.
- `'receiver_extract'`: the receiving room's extract fans (MEV) draw it. **Refused** unless the room's extract,
  Σ flow × share running, is at least the transfers it draws in every hour (path `interzone_air[i].transfer.balance`,
  the message names the hour), unless the run takes the ventilation entries (`options.ventilation 'document'`), and
  with weather-driven air (the fan is in the room's pressure balance there; not yet). Of the fan's flow, q now comes
  from the source room instead of outdoors, so the source room takes q of outdoor make-up air: the source's conductance
  to outdoor air rises by ρc·q, the receiver's falls by ρc·q (ρc = ENGINE_CONSTANTS.rho_c_air, as the fans'). Each is
  its own breakdown line, `term: 'transfer_make_up'`, `opening_id` (Rule 9). The source's and receiver's make-up lines
  and the transfer line sum to ρc·q·[(θ_e − θ_A) − (θ_e − θ_B) + (θ_A − θ_B)] = 0.
  EnergyPlus: `ZoneMixing` into the receiver; the receiver's fan `ZoneVentilation` schedule reduced by q; the source
  takes `ZoneInfiltration:DesignFlowRate` "transfer make-up" at q.
- A source room with a supply (and no extract in the receiver) has no form here: the schema's supply-only kind does not
  exist (MVHR is balanced). Not done.

L12: the translator's door note says EnergyPlus moves about 20 % more air (0.221 with its density factor, and F_Flow 1.1).

**Gates, written before running:**
- a7 (hand, network level): A held at 20 °C, B free losing 30 W/K to 0 °C, B's extract 100 l/s, transfer 50 l/s A→B
  drawn by it: A's ventilation conductance ρc·q, B's ρc·(0.1 − q). By hand
  θ_B = (UA + ρc·q)·20 / (UA + ρc·q + H_out + ρc·(0.1 − q)); A's heating UA·(20 − θ_B) + ρc·q·20. Gate 1e-6.
- a8 (model): the cooled room with an extract fan in the receiving room and a `'receiver_extract'` transfer: every zone
  closes; the building's Σ of `interzone_air` + `transfer_make_up` lines is 0 (1e-6 of the make-up line); a `'returns'`
  transfer's two lines cancel; refusals by path (balance missing; no extract; extract smaller than the transfer in some
  hour; weather-driven air; run without ventilation entries).
- b1 re-run with case 1 as one `'returns'` transfer of 100 l/s (EnergyPlus: the translator's ZoneCrossMixing; case 1x
  now the two ZoneMixing written by the referee script). Same gates as b1.
- b3 (case 3, new): B has an extract fan of 100 l/s, always on; case 3: plus a transfer of 60 l/s A→B drawn by it;
  case 3₀: the fan alone. Annual heat into B by the transfer, ours within 5 % of EnergyPlus's; B's annual mean within
  0.5 K; B's hourly RMS ≤ 1.0 K; the change in A's heating + cooling (case 3 − case 3₀) within 10 % of EnergyPlus's.

**Result of the review fix (after the gates above).** a7, a8 pass (15 tests). b1 re-run with one returning transfer
(ZoneCrossMixing): every number as before (heat −0.17 %, +0.013 K, RMS 0.071 K, change +0.97 %). b3 all pass: heat
into B +2.4 %, B mean +0.039 K, RMS 0.074 K, change in A −0.45 %; the building's air lines sum to 2 × 10⁻¹¹ kWh.
Existing documents still hash-identical to main.
