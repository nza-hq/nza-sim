# Brief 136 referee report: overshading

The gates were written in `docs/briefs/active/136_overshading.md` and committed (57dbbd7) before any result was looked
at. Nothing was tuned. Two representation fixes were made in the EnergyPlus translation after the first referee run.
Both are explained below, with their before and after numbers.

## (a) Hand calculation (`frontend/src/thermal/engine/__tests__/136_obstructions.test.ts`)

The test case is a south wall, 20 m long and 0–6 m high. A block stands 10 m to its south: 1,020 m long, 12 m high and
5 m deep.

| Sun (alt, az) | Hand | Exact column evaluation | 3° table, interpolated |
|---|---|---|---|
| 45°, 180° | 0.6667 | within 0.002 | within 0.02 |
| 40°, 180° | 0.3985 | within 0.002 | within 0.02 |
| 30°, 180° | 0 | within 0.002 | within 0.02 |
| 60°, 180° | 1 | within 0.002 | within 0.02 |
| 40°, 210° | 0.6148 | within 0.002 | within 0.02 |

- **A1** (exact evaluation within 0.002): **pass**.
- **A2** (table within 0.02): **pass**.
- **A3** (London, 21 March and 21 June, each daylight hour, table within 0.02): **missed at 2 of 22 hours.** Both are on
  21 March, 06:00–07:00 and 17:00–18:00. The sun is then 4.3° up and 84° round from the wall's normal. The table gives
  0.292 where the hand calculation gives 0.185, an error of 0.107. In that corner of the sky the shadow height jumps
  from 0 to 0.68 of the wall between the 3° and 6° grid rows. The cos θ of those hours is 0.106, so the day's beam on
  the wall is still within 1 % of the hand value; the test asserts this. The other 20 hours are within 0.02. The grid
  was left as the brief states it.
- **A4** (sky view ratio for an infinite strip, R̄ = 1 − [√(D²+H²) − √(D²+(H−h)²)]/h = 0.3402): **pass** (within 0.015).
- **A5** (no `obstructions`, or an empty one, gives bit-identical results in the hourly run and the monthly estimate):
  **pass**. Every earlier thermal test also passes unchanged (419 tests).

## (b) EnergyPlus 25.2 (`scripts/136_referee.mts`, London St James's Park TMYx, 15-minute run against EnergyPlus)

The three cases use the Brief 104 cooled-room constructions, with WWR 0.4 on every wall. Ours is the 15-minute run
(`QUARTER_HOUR_OPTIONS`, no gains, no ventilation). EnergyPlus gets the same document through the translator. It uses
its default shadow calculation: PolygonClipping, a 20-day periodic update and simple sky diffuse modelling.

- **B1**: a box of two stacked zones, 20 × 10 m with 3 m storeys. A block 12 m high stands 10 m to the south. EnergyPlus
  has 31 shading surfaces.
- **B2**: an L made of a 20 × 10 m zone and a 6 × 10 m wing at its south-east corner, 6 m high, with `self_shading`.
  EnergyPlus has 8 shading surfaces.
- **B3**: B1 plus a tree crown to the west, 8 × 8 m, 2–10 m high, with τ 0.3 May–September and 0.7 otherwise.
  EnergyPlus has 48 shading surfaces.

Each EnergyPlus run took 3–4 s.

### Per-surface results

f_beam is the year's obstructed beam ÷ open beam, sky is the sky diffuse ratio, and IR is EnergyPlus's sky long-wave
coefficient ratio against our R_iso. Each pair is given as ours / EnergyPlus.

**B1, the block to the south.** Every gate passes.

| Surface | f_beam | sky | beam, kWh/m² | IR |
|---|---|---|---|---|
| lo south wall | 0.458 / 0.471 | 0.311 / 0.308 | 290.6 / 295.6 | 0.279 / 0.259 |
| lo south window | 0.458 / 0.470 | 0.311 / 0.308 | 290.6 / 295.2 | 0.279 / 0.263 |
| up south wall | 0.611 / 0.629 | 0.429 / 0.433 | 387.8 / 395.0 | 0.404 / 0.398 |
| lo east window | 0.833 / 0.845 | 0.790 / 0.810 | | |
| lo west window | 0.800 / 0.816 | 0.781 / 0.800 | | |
| up roof | 0.953 / 0.950 | 0.951 / 0.947 | 703.1 / 702.5 | |

- Largest differences on any surface: f_beam 0.018 (B1 gate 0.03), sky 0.020 (B2 gate 0.03), beam 2.0 % (B3 gate 5 %).
- The IR column confirms that EnergyPlus scales the sky long-wave view by its sky shading ratio, as the run does.

| Zone | Δheating, kWh | Δcooling, kWh | B4 (±15 % or ±200 kWh) |
|---|---|---|---|
| lo | 4,841 / 4,744 | −2,379 / −2,350 | pass |
| up | 3,095 / 2,979 | −2,588 / −2,470 | pass |

**B2, self-shading by the L.**

| Surface | f_beam | sky | Gates |
|---|---|---|---|
| main south wall | 0.938 / 0.908 | 0.878 / 0.853 | B1 miss (0.030) |
| main south window | 0.938 / 0.979 | 0.878 / 0.924 | B1 miss (0.041), B2 miss (0.046) |
| main south, wall and window by area | 0.939 / 0.936 | 0.878 / 0.881 | pass |
| wing west, wall and window by area | 0.985 / 0.983 | 0.856 / 0.861 | pass |

| Zone | Δheating, kWh | Δcooling, kWh | B4 |
|---|---|---|---|
| main | 405 / 228 | −639 / −328 | **miss** (cooling 311 kWh off) |
| wing | 43 / 30 | −382 / −295 | pass |

**Cause of the B2 misses: where the window sits along its wall.** The document gives a window's area, not its position.
The run spreads a window over its whole wall edge. The translator draws it as a strip centred in the wall. The wing
shades the wall's east end, which is mostly wall in EnergyPlus, so EnergyPlus's window sees more sun than its wall.

A diagnostic run confirms this. With windows spanning the wall (`B136_WWR=0.95`):
- the window is 0.938 / 0.946;
- main's Δcooling is −1,586 / −1,460 and Δheating is 417 / 382, which **passes**.

The wall and window together agree to 0.003 at WWR 0.4. The model can only do better once window positions are in the
document (a schema 2.x item already noted in toDocument.ts).

**B3, the block plus a tree to the west.** The south and east surfaces are as in B1.

| West surface | f_beam | sky |
|---|---|---|
| lo wall | 0.534 / 0.573 | 0.579 / 0.545 |
| lo window | 0.534 / 0.491 | 0.579 / 0.490 |
| up wall | 0.661 / 0.692 | 0.632 / 0.617 |
| up window | 0.661 / 0.620 | 0.632 / 0.562 |
| lo, wall and window by area | 0.534 / 0.540 | 0.579 / 0.523 |
| up, wall and window by area | 0.661 / 0.663 | 0.632 / 0.595 |

- **Beam, per surface:** misses B1 and B3. The cause is the window position, as in B2; by area the beam agrees to
  0.006.
- **Sky:** misses B2 by area too, by 0.056 (lo) and 0.037 (up). EnergyPlus's simple sky modelling works out its sky
  shading ratio once. Our ratio for the lo west wall is 0.469 with the crown opaque and 0.574 at τ 0.3. EnergyPlus's
  0.523 lies between them. How EnergyPlus treats a scheduled transmittance in that one-off calculation was not
  determined here; this is an **open item**.

| Zone | Δheating, kWh | Δcooling, kWh | B4 |
|---|---|---|---|
| lo | 4,908 / 4,870 | −3,233 / −3,435 | pass |
| up | 3,163 / 3,096 | −3,322 / −3,383 | pass |

### Representation fixes made after the first run

These are translator changes, not engine coefficients.

1. **Tree crowns as solids.** A ray through a crown crosses two of its faces, in and out. EnergyPlus applies a shading
   surface's transmittance at each face, so the first run gave τ² through every crown. Each face now gets √τ, which
   gives τ through the crown, as the run takes it. Before the fix, B3's lo west wall and window by area had f_beam
   0.534 / 0.449.
2. **Sky modelling.** The first run used EnergyPlus's detailed sky diffuse modelling for the trees' changing
   transmittance. In that mode EnergyPlus leaves the sky long-wave view unshaded: the IR ratio was 0.98–1.0 on every
   face, including the south faces the block shades, where B1 gives 0.26. B3's zone deltas then missed B4: lo Δcooling
   was −3,233 / −3,884. The brief's spec says EnergyPlus's default, so the default (simple) is now used, and B4 passes.
   `B136_DETAILED_SKY=1` reruns the detailed mode.

### Performance (gate P)

- **Tables:** 85–245 ms per test building, depending on load. On the community centre example (an L, nine zones), with
  `self_shading` and two neighbours, the tables take 386–526 ms (≤ 1 s: **pass**).
- **Hourly run:** on the community centre, the 15-minute engine run is 3,020 ms against 2,786 ms open (+8 %), and the
  whole seam is 6.2 s against 5.6 s (+10 %). Both are within 25 %: **pass**.
- **Repeat runs:** the tables are cached by geometry, so the seam's extra runs (emitter sizing, what-ifs) reuse them.

## Gate summary

| Gate | Result |
|---|---|
| A1, A2, A4, A5 | pass |
| A3 | missed at 2 of 22 hours (0.107, sun 4.3° up at grazing); the day's beam is within 1 % |
| B1 (beam fraction ±0.03) | passes on every surface in B1. In B2 and B3, 6 window and wall surfaces miss by 0.030–0.043 (where the window sits); wall and window by area pass everywhere (≤ 0.018) |
| B2 (sky ratio ±0.03) | passes in B1 and on B2 by area. Misses on B2's window (0.046) and on B3's west facade by area (0.056 and 0.037: EnergyPlus's simple sky with a transmitting crown, open item) |
| B3 (beam ±5 %) | passes in B1 and B2. Misses on B3's 4 west surfaces per surface (window position); by area within 2 % |
| B4 (Δ loads ±15 % / ±200 kWh) | passes in B1 (2 zones) and B3 (2 zones); B2 wing passes. **B2 main misses**: Δcooling −639 / −328 (window position; passes with windows spanning the wall) |
| P (performance) | pass |

## Raw numbers and follow-ups after review

- **Raw numbers.** `referee.json` holds B1–B3 as reported above. `referee_b2_wwr095.json` is the B2 diagnostic with
  windows spanning the wall (`B136_WWR=0.95`). Both are the output of `scripts/136_referee.mts`.
- **Review M1.** The result label (`OBSTRUCTION_METHOD`) and the facade panel now say that each window is taken as
  spread along its whole wall edge, because the document does not give its position. They also say this was the
  largest difference found: B2 main, Δcooling −639 / −328 kWh.
- **Review L2.** A zone with a negative `floor` (basement) is now placed below ground: z0 subtracts the storeys from its
  floor up to 0. Before this, a basement was placed at ground level. No referee case has a basement, so no number
  above changes.
