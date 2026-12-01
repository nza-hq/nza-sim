# Design-note extract: Room passports → NZA Sim (field map, v0.1)

Brief 128, Appendix A (verbatim).

Source: Notion "Design note: Room passports → NZA Sim (field map, v0.1)", 1 Dec 2026. Canonical copy is in Notion; this extract exists because Claude Code cannot read Notion in non-interactive sessions.

- **What a passport is.** One record per room in decodED (NZA's client data platform). It is keyed to the room drawn in nza-spaces (NZA's room-drawing module). The room's official ID and area come from the client's area schedule (Hartpury's). DIALux, IES, O&Ms and the university's TRAC space return are evidence attached to the room, not authorities.
- **How passports reach NZA Sim.** Into the Plan, not the Model Document. The Plan is the only layer where rooms exist. NZA Sim's `toDocument` does zoning, surfaces and adjacency, and decodED must not reimplement it.
- **One zone per room** for the first two Hartpury buildings (ULH and CLC), so results per zone are results per room.
- **Room ID convention proposed to Hartpury:** `BuildingUPRN-ZONE-FLOOR-ROOM`, e.g. `12345-Z1-00-001`.
  - UPRNs are not yet chosen, and Hartpury is renaming rooms now, so the ID will change at least once.
  - decodED therefore holds its own immutable internal key and the Hartpury ID. The Hartpury ID is the one shown and exported.
- **NZA Sim backlog for Hartpury, priority order:**
  1. External room ID on PlanRoom, plus results per room (this brief).
  2. Central AHU (supply temperature, coils, heat recovery, VAV).
  3. Workspace: more than one system per service per room, with capacity-led top-up.
  4. Per-floor storey height.
  5. MVHR heat recovery and SFP per unit.
- **Decision log, 1 Dec 2026:**
  - Passports in decodED.
  - Area schedule leads.
  - Drawn geometry is the source of truth.
  - Systems layered as in IES (plant → distribution → terminal).
  - The passport stores the nza-spaces room ID as its geometry link.
  - TRAC 2025 (name-keyed, no room ID, no hours) is evidence only.
