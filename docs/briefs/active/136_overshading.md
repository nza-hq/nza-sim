# Brief 136: overshading by neighbouring buildings, trees and the building's own wings

**Decision.** Linzie Brown, 4 Dec 2026 (overnight list of calculation capabilities NZA Sim lacks, item "overshading").
Today the only shading is the overhang/fin factor per window (engine/shading.ts; PR #87 adds window frames by sun
position). Nothing shades a surface from another building, a tree, or the building's own L-shape or courtyard wings.

## Scope (Rule 10)

**Module.** Building, State 1 envelope term "solar gains through glazing" and "solar on opaque surfaces"; the sky
long-wave view of an outside face. No occupancy, system or control is added. Trees are stated obstructions with a stated
transmittance, not an Operation-module blind.

**Not in scope.** Window frames, overhangs and fins (shading.ts, PR #87: not touched, not duplicated; obstruction and
frame factors multiply). Reflections from neighbours (EnergyPlus's FullExterior without reflections, the referee, does
not reflect either). Daylight (Brief 137).

**Tiers.**
- The hourly / 15-minute run (model.ts): beam, sky diffuse (Perez split as EnergyPlus) and the sky long-wave view.
- The instant monthly estimate (monthly.ts): the same per-surface solar, summed by month (a tiny edit; PR #86 owns
  monthly.ts). Its sky long-wave view stays unobstructed, said in its label.
- EnergyPlus translation (toEnergyPlus.ts): neighbours and trees as `Shading:Site:Detailed`, the building's own zones as
  `Shading:Building:Detailed`, placed around each outside surface (see Part 3).

**Backwards compatible.** A new OPTIONAL top-level document field `obstructions`, no SCHEMA_VERSION bump. A document
without it runs exactly today's code path (no table is built, the same cached irradiance objects are used).

## Part 1: document (schema/model.ts)

```
obstructions?: {
  self_shading: boolean          // the building's own zones (extruded floor outlines) shade its outside surfaces
  blocks: [{ id, label?, footprint: [x, y][] (≥3), bottom_m, top_m }]   // neighbouring buildings / walls
  trees:  [{ id, label?, footprint, bottom_m, top_m,                    // a crown as an extruded solid
             transmittance_summer, transmittance_winter, summer_months: (1..12)[] }]
}
```
Footprints are site metres, x east, y north, with the same origin as the zones' polygons; the zones are turned by
`building.orientation_deg` about that origin, obstructions are not (they stay where they are on the site). Every number
is stated; nothing is filled. A tree's two transmittances are the user's, labelled "stated" in the result.

## Part 2: engine (new engine/obstructions.ts)

**Geometry the document already has.** Surfaces carry area, tilt and azimuth, not corners. Zones carry a floor polygon,
floor index, storeys and storey height. So:
- a zone is a prism: its polygon (turned by orientation) from z0 to z0 + storeys × height_m; z0 is the sum of the
  storey heights below its floor (the lowest conditioned zone height on each floor; a loft's own height is its mean,
  so a pitched roof is a box of its mean height: stated approximation);
- an outside wall or window of zone Z facing azimuth A sits on the edges of Z's polygon whose outward normal is A
  (±1°), on the parts of those edges that are not against another zone (a point 5 cm out is not inside another zone's
  prism at that height). Several surfaces on one edge group (wall, door, window) share the group's sunlit fraction
  (the document does not say where along the edge each one is): stated approximation;
- a roof (and a rooflight) of zone Z is its polygon at the zone's top, the parts no zone stands on;
- a surface that cannot be placed (no matching edge) keeps full sun and is listed in the result's `not_placed`, named
  by path (Rule 2: listed, not hidden).

**Sunlit fraction.** For a sun direction (altitude α, azimuth γ), from a vertical line on a wall (or a point on a
roof), the ray's plan path is the same at every height, so each prism it crosses at plan distances [d_in, d_out]
shades exactly the heights z ∈ [z_b − d_out·tan α, z_t − d_in·tan α] (exact in height). A wall is sampled in plan at
columns about 0.5 m apart (4 to 24 per edge), a roof at a grid of points (at most about 100). A tree's interval
passes its transmittance; overlapping trees multiply.

**Resolution (stated).** The sunlit fraction is tabulated once per placed surface group on a sky grid of 3° in
altitude (0° to 90°, 31 rows) and 3° in azimuth (120 columns), and bilinearly interpolated at each hour's sun position
(the run's own sun track: actual day, apparent solar time). Nodes behind the surface are left out of the
interpolation. Trees: one table per distinct set of trees in leaf (by month).

**Diffuse sky.** Isotropic sky view ratio R_iso = Σ f·cos θ·dΩ / Σ cos θ·dΩ over the same grid (the sky the surface
faces). Horizon band ratio R_hor: the same over the rows below 6°. On the Perez sky the run's diffuse becomes, as
EnergyPlus's AnisoSkyMult:
  DHI · max(0, (1 + cos β)/2·(1 − F1)·R_iso + F1·cs·f_beam + F2·sin β·R_hor)
(circumsolar shaded as beam). On the isotropic sky: DHI·(1 + cos β)/2·R_iso. Ground-reflected: not shaded (as
EnergyPlus without reflections).
**Sky long-wave.** The face's sky view × R_iso, the rest to the ground at air temperature (EnergyPlus multiplies
ViewFactorSkyIR by its isotropic sky shading ratio; to be confirmed against its outputs in the referee).

**Result** (`results.obstructions`, optional): method label, grid, time taken, per surface the year's beam sunlit
fraction (Σ obstructed beam ÷ Σ open beam) and R_iso, per facade (zone-independent, by azimuth) the area-weighted
figures, and `not_placed`.

## Part 3: EnergyPlus

The translator sets each surface's rectangle far from the others (geometry is not in the document). With
obstructions, around each outside surface's rectangle it places copies of the obstructions, moved so that the
rectangle sits where the surface is on its edge (centred along the exterior part of its edge group, from z0) or roof
(centred on its zone's polygon at its top): neighbours and trees as `Shading:Site:Detailed` (trees with a monthly
transmittance schedule), the building's own zones (when `self_shading`) as `Shading:Building:Detailed`. EnergyPlus then
works out the shadows itself (PolygonClipping, its default periodic update). Where a group has more than one edge the
rectangle is placed on its longest edge, and a note says so.

## Part 4: UI

Results: a "Sun on each facade" table (facade, beam sunlit %, sky view %) with the method label, when the document has
obstructions. 3D: the plan's obstructions (passed through to the document by toDocument) are drawn as grey boxes and
green crowns if the Plan3D hook is simple; otherwise listed. No editor for entering obstructions in this brief (open
item).

## Referee spec (written before any result was looked at)

**(a) Hand calculation** (`engine/__tests__/136_obstructions.test.ts`). A south wall (azimuth 180°) 20 m long, 0–6 m
high; a block 10 m south of it (its north face at y = −10), 1020 m long (x −500 to 520), 12 m high, 5 m deep.
- Sun due south at altitude 45°: shadow top 12 − 10·tan 45° = 2 m → sunlit 4/6 = 0.6667.
- Sun due south at 40°: 12 − 8.391 = 3.609 m → 0.3985. At 30°: 12 − 5.774 = 6.23 > 6 → 0. At 60°: → 1.
- Sun at azimuth 210° (30° west of south), altitude 40°: plan distance 10/cos 30° = 11.547 m, shadow top
  12 − 11.547·tan 40° = 2.311 m → 0.6148.
- Gate A1: the exact column evaluation within 0.002 of each. Gate A2: the table, interpolated, within 0.02.
- Hours: London (51.5° N) on 21 March and 21 June, each daylight hour, sun from the engine's sunPosition; hand
  sunlit fraction from the same trigonometry. Gate A3: within 0.02 every hour.
- Sky view: for an (effectively) infinite strip of height H at distance D, a vertical surface point at height z sees
  sky ratio 1 − sin ε, ε = atan((H − z)/D); over 0 ≤ z ≤ h:
  R̄ = 1 − [√(D² + H²) − √(D² + (H − h)²)] / h = 1 − (15.6205 − 11.6619)/6 = 0.3402.
  Gate A4: R_iso within 0.015.
- Gate A5: a document with `obstructions` absent gives bit-identical zone results to today; `obstructions` with no
  blocks, no trees and `self_shading: false` also bit-identical.

**(b) EnergyPlus 25.2** (`scripts/136_referee.mts`, London St James's Park TMYx). Same translator path as "Run in
EnergyPlus", with the obstructions as Shading:Site:Detailed / Shading:Building:Detailed, PolygonClipping (default).
Cases: B1 a box (20 × 10 m, 2 zones stacked, windows on all sides) with a 12 m block 10 m to its south; B2 an L-shaped
building (two zones, a wing to the south at one end) with `self_shading: true` and no neighbours; B3 B1 plus a tree
(summer 0.3, winter 0.7) to the west.
Compared per outside surface (walls and windows): annual incident beam (EnergyPlus "Surface Outside Face Incident
Beam Solar Radiation Rate per Area") and sky diffuse ("… Incident Sky Diffuse Solar Radiation Rate per Area"), each
obstructed case against the same case with no obstructions in the same engine; and zone heating and cooling loads.
- Gate B1: each shaded surface's annual beam sunlit fraction (obstructed ÷ open, same engine) within 0.03 of
  EnergyPlus's.
- Gate B2: each shaded surface's annual sky diffuse ratio within 0.03 of EnergyPlus's.
- Gate B3: each surface's annual obstructed beam within ±5 % of EnergyPlus's (or ±2 kWh/m² where smaller).
- Gate B4: the change in each zone's annual cooling and heating from the obstructions within ±15 % of EnergyPlus's
  change (or ±200 kWh where that is larger).
- Performance gate P: building the tables for the community centre example with `self_shading` and two neighbours
  takes ≤ 1 s, and the hourly run with them is no more than 25 % slower than without. Reported with the timings.

## Deliverables

1. This brief (committed first). 2. Schema field + engine/obstructions.ts + hourly + monthly + tests.
3. Translator + referee script + `docs/audit/136/referee.md`. 4. UI. 5. STATUS.md, capability note, PR.
