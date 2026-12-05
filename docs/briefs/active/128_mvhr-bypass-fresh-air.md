# Brief 128: MVHR summer bypass, and the rooms' fresh air at "+ Spaces"

3 Dec 2026. Asked for by Linzie (3 Dec 22:15, "keep going and fixing it and improving it"), agreed in the project chat
23:16 after the student tower stress test (`sim2/student-tower`, PR #88).

## Scope (CLAUDE.md Module scopes)

- **Systems** (MVHR summer bypass): a ventilation system's recovery effectiveness and its control. In scope: "per-system
  efficiency … recovery effectiveness, control mechanism". No envelope physics.
- **Spaces / "Results include" lens** (fresh air at + Spaces): the space type states the fresh air it needs (demand);
  Linzie's rule "Spaces is demand, Systems is energy". At + Spaces the rooms get that air as plain outdoor air (no heat
  recovery, no fans); at + Systems the ventilation system delivers it (recovery, fans, bypass). Rule 8: the system is
  removed at + Spaces, not muted; what stays is the space's own stated need.

## BEFORE DOING ANYTHING

- [ ] Read CLAUDE.md Rules 7–11, the Brief 105 Part 3 ventilation header (`thermal/engine/ventilation.ts`), Brief 115's
      air lines (`airflow.ts`, `network.ts air_at`).
- [ ] Check the office (PR #86) and school (PR #87) threads' files: both touch `model.ts`, `seam.ts`, `toDocument.ts`,
      `toEnergyPlus.ts`. Keep hunks small.

## Part 1: summer bypass in the engine

- Schema: ventilation entries gain `bypass_above_c` and `bypass_outdoor_min_c` (optional, nullable; no version change:
  older documents state no bypass). With `summer_bypass: true` both are required (no fallbacks).
- Rule, each step, from the room's air temperature at the step before (as opening windows decide):
  bypass open when room > `bypass_above_c` and outdoor < room and outdoor ≥ `bypass_outdoor_min_c`. Open: the
  supply air is outdoor air (recovery 0); shut: the stated recovery.
- Engine: one air line per bypassing MVHR entry (network `air_at`), conductance ρc·q·η·running while open, at the
  outdoor air's ρc when the run uses it. Reported inside that entry's `mechanical_ventilation` line (Rule 9: every
  watt in one line), and the hours open per zone in results.
- Verification: hand case (one room, held above the threshold, outside between the limits → H rises by ρc·q·η);
  closure; no change when no entry bypasses.

## Part 2: EnergyPlus referee

- The translator gives EnergyPlus the run's bypass hours: the MVHR's outdoor air each hour at q·(1 − η) shut and q
  open (Schedule:File), as it is given the run's window air. Labelled: EnergyPlus checks the heat, not the decision.
- Referee: the 4-storey tower with and without bypass, run vs EnergyPlus.

## Part 3: fresh air at "+ Spaces"

- `levelDocument('spaces')`: each MVHR / MEV entry becomes the space's fresh air as plain outdoor air (kind
  'natural', no recovery, no fans, its flow and hours kept). Rooms with opening windows: windows are removed at this
  level, so the entry is allowed. Labelled in the run's notes.
- Verification: tower at + Spaces shows a ventilation line and real heating demand; + Systems unchanged.

## Part 4: editor and example

- Systems step: an MVHR system states its bypass (on/off, room temperature, outdoor minimum). Student tower uses it.
- Rerun the tower checks, update the report, STATUS.md.
