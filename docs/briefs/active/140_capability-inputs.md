# Brief 140: input screens for the overnight capabilities (130, 132, 135, 136, 137, 138)

**Decision.** Linzie Brown, 4 Dec 2026: the ten capabilities merged on `sim2/capabilities-all` (PR #100) must be usable.
Six had document fields and engines but no screen, so only a hand-edited document could use them. This brief adds their
inputs in the existing editor, placed by Linzie's rules: a left pillar of steps, dropdowns not icon tiles, "Spaces is
demand, Systems is energy", Profiles say when; plain words; every input labelled with its source; nothing filled in
silently.

## BEFORE DOING ANYTHING
- Read CLAUDE.md, STATUS.md, Briefs 130, 132, 135, 136, 137, 138 and `thermal/schema/model.ts` (their fields).
- Follow how 131 (Carbon, cost, PV), 133 (ground) and 134 (fans) added theirs: plan field → `toDocument.ts` → schema.

## Scope (Rule 10)
UI and the plan → document path only. No engine, schema or physics change: every field written already exists in the
schema and is refereed by its own brief. Modules: Building (obstructions, daylight geometry from the drawing, openings
between rooms), Operation untouched, Systems (curves, losses, coil, dimming, occupancy sensing), Spaces/Internal gains
(moisture sources and humidity limits, the room's daylight inputs: demand).

## Where each input sits
| Brief | Input | Screen | Document |
|---|---|---|---|
| 130 | Performance curve: fixed or curve; heat source; rated points table or published curve (Ruhnau 2019); delivers to; weather compensation; lowest steady output; Cd | Systems, Heating / Cooling, the system's panel, "Performance curve" | `system_groups[].performance` (+ `source` for a heat pump) |
| 132 | Store standing loss (declared / UA / insulation, where it is) and pipe runs (where, length, water temperature, W/m·K or pipe and insulation, when hot, months) | Systems, Hot water / Heating, "Losses" | `store_loss`, `pipework[]` |
| 135 | Moisture balance on/off, people's activity (ASHRAE table), moisture sources (g/h on a schedule), dry above / add below, capacity multiplier | Spaces, space type, "Moisture and humidity" | `zones[].moisture` |
| 135 | Cooling coil's leaving air | Systems, Cooling, "Moisture: the cooling coil" | `zones[].moisture.cooling_coil_supply_c` |
| 136 | Own wings shade it; neighbouring buildings and trees by distance, bearing, width, depth, height (trees: sun through in leaf / bare, months in leaf); a small site plan | Site, "What shades the building" | `obstructions` (footprint worked out from the placement) |
| 137 | Working plane, reflectances, ground, glass VT (stated or g × ratio), dirt, obstruction angle, control points | Spaces, space type, "Daylight" | `zones[].daylight` (window wall, depth, sill and head from the drawing) |
| 137 | Daylight control (kind, setpoint, least power / light, steps), occupancy sensing F_O | Systems, Lighting, "Daylight dimming and sensors" | `daylight_control`, `occupancy_factor_fo` |
| 138 | Openings between rooms: kind, the two rooms (dropdowns), width / free area, height, Cd, open by, open when; a stated transfer (from, l/s, when, how the air goes back) | Shape, Rooms, "Openings between rooms" | `interzone_air[]` |

## Rules kept
- Nothing filled: every box starts empty. A field the schema lets be null is written as null and the engine refuses it by
  path; a field the schema needs leaves that item out with a note naming what it needs and where.
- Figures from the drawing are said so: a room's window wall (the way with the most glass), its depth (floor area ÷ that
  wall's length), its glass's lowest sill and highest head.
- Refusals in plain words: `sim2/run/capabilityWords.ts` names the system, room or opening, keeps the engine's reason and
  says where it is typed (through `seam.ts explain`).
- A plan with none of the new fields writes exactly the document it wrote before.

## Parts
1. Plan fields and the document (`geometry/capabilities.ts`, `plan.ts`, `toDocument.ts`), tests
   `geometry/__tests__/capabilities.test.ts`. Verify: vitest; the three examples unchanged.
2. Screens (`geometry/CapabilityInputs.tsx`, `GeometryLab.tsx`, `lab.css`, `Plan3D.tsx` skips unfinished obstructions).
3. Plain words (`run/capabilityWords.ts`, `seam.ts`), tests `run/__tests__/capabilityWords.test.ts`.
4. Browser check at 1440×900 on the extended school with every input set; screenshots in
   `/mnt/project-files/nza-sim/capabilities/inputs/`. STATUS.md.

## Not done
- Rooflights, more than one window wall per room, and a per-room depth other than the drawing's (the engine's limits).
- Obstructions placed by dragging on the drawing (typed by distance and bearing only).
- Library entries for heat pump / chiller data sheets (rated points are typed).
