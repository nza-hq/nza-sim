# Brief 128: final report (a room's reference, carried to results by room)

Brief: [`docs/briefs/active/128_room-ref.md`](../../briefs/active/128_room-ref.md), revision P02 (Chris, 2 Dec 2026). Design-note extract: [`docs/design-notes/128_room-ref.md`](../../design-notes/128_room-ref.md).
Branch `chris/128-room-ref` off `main` @ `ab836e7`. PR [nza-hq/nza-sim#84](https://github.com/nza-hq/nza-sim/pull/84), open, not merged.

## What changed

| Part | Commit | Change |
|---|---|---|
| P1 | `116491f` | Brief and design-note extract landed; `current.md`; STATUS (before lines; Known issues: the two 123 briefs, the lockfile). No code. |
| P2 | `5ec4628` | `PlanRoom.ref?` and `PlanRoom.source_key?` (`sim2/geometry/plan.ts`). `setRoomRef(plan, id, typed)`: trimmed; empty removes the key (never `""` or `null`). Nothing changes either field on load, so a saved plan reopens byte for byte (decision 7). `copyBlock` (`outline.ts`), the one room copy, gives copies neither field; halve, divide, box and refit already make new rooms bare. `duplicateAsks(plan)` (`asks.ts`): one ask per repeated reference or linked record, every floor, naming each room; flags, never blocks. |
| — | `f02c40f` | Brief revised to P02: Part 3 and the Part 4 table handed to the editor thread; Part 4 demand only. |
| P4 | `869149f` | `sim2/run/byRoom.ts`: `byRoom(plan, summary)` and `toCsv(rows)`. One row per document zone (lofts included), joined on zone id; every per-zone figure the run seam's `Summary` holds, as it holds it; only the rooms' area sum and kWh/m² are worked out; no fuel, cost or carbon; nothing split between rooms. CSV: headers with units ("Heating demand (kWh)"), multi-room cells joined by `; `, RFC 4180 quoting, CRLF, UTF-8 byte-order mark. |
| P5 | this commit | This report; STATUS; `current.md`. |

Not changed: the model document and its schema (2.12), `upgrade.ts`, either engine, the EnergyPlus translator, `nza_engine/`, `api/`, the duplicate-123 brief files.

## Tests

`frontend/src/sim2/geometry/__tests__/roomRef.test.ts` (7):
1. A plan with references and linked records (awkward values: quotes, a comma, accents, a UUID) round-trips through the app's save and load (`canonicalJSON` of the JSON round trip; `upgradePlan` on load), byte-identical, and saves again to the same text.
2. A plan without them round-trips with no `ref` / `source_key` keys anywhere.
3. A copied block's rooms have neither field; the originals keep both. Halving: the piece keeping the id keeps its own, the new piece has none. *Fails with the `copyBlock` change undone.*
4. The same reference on rooms on two floors gives exactly one ask naming both (seen the same from either floor); different references, or none, give none; a repeated linked record is its own ask.
5. `" X "` is stored as `"X"`; `""` and `"   "` remove the key; the linked record and other rooms are untouched.
6. `buildDocument` is deep-equal with and without references on every room; no reference reaches the document.
7. Switching floors keeps both fields on every floor.

`frontend/src/sim2/run/__tests__/byRoom.test.ts` (4), over a real run (the two-zone fixture with a cold gable roof, so there is a loft; zone 2 halved into two rooms; `buildDocument` → `simulate`, Denver weather):
1. Rows are the Summary's zones, in order. Zone 1: one room, R1 and its linked record. Zone 2: `rooms_in_zone` 2, references "R2; R3", the note "2 rooms share this zone; results are for the zone", heating and cooling demand and the model floor area equal to the Summary's exactly; kWh/m² is demand ÷ the rooms' area to one decimal place.
2. The rows' heating and cooling demand sum to `Summary.building` within 0.01 kWh (the building figures are the sum over its zones, the loft's included).
3. A zone the Summary has no entry for keeps its rooms and has blank figures (null, not 0); with no run, every zone with rooms is blank; the loft row has no rooms, a blank area and kWh/m², and its own figures.
4. A reference with a comma and quotes, and one with a comma and accents, read back intact from the CSV's bytes through SheetJS; a blank figure is an empty cell; headers are the column list and none says "energy". *Fails with the CSV quoting removed.*

Suite (`npx vitest run`, frontend): **before** (main @ `ab836e7`) 65 files, 634 passed, 4 skipped (638); **after P2** 66 files, 641 passed, 4 skipped (645); **after P4** 67 files, 645 passed, 4 skipped (649). `npm run build` clean throughout. The repo has no type-check step; a one-off strict `tsc` finds nothing in the new code (the tests' only errors are the missing Node types, as in other tests).

## Anchor (unchanged)

`node scripts/_brief93_anchor.mjs --fixture`:

- Before, `main` @ `ab836e7`: `"source": "fixture:validation/fixtures/bridgewater_anchor_v2.yaml"`, `"eui_kwh_per_m2": 133.2`
- After P2 and after P4, `chris/128-room-ref`: `"source": "fixture:validation/fixtures/bridgewater_anchor_v2.yaml"`, `"eui_kwh_per_m2": 133.2`

## Screenshots

None. This thread built no screen: Part 3 and the "Demand by room" table and button were handed to the editor thread (P02). Their screenshots (room panel empty, filled, with a linked record; a list with a reference; the reload; the table after a run) come with that work.

## Escalations and findings

- **Trigger 4 (P2, 1 Dec):** the Rooms step screens are the editor thread's (every recent brief gives it the screens; every change to `GeometryLab.tsx` since 18 Nov is its `sim2/*` work). Accepted in P02: Part 3 plus the table go to the editor thread.
- **`annual.by_zone` is never filled (P2, 1 Dec):** the Results schema declares it, but no engine fills it. The run seam's Summary gives each zone demand, not energy by end use and fuel, and fuel is held per system, not per zone. Accepted in P02: Part 4 is demand only; per-room energy by fuel is a later engine brief, if Hartpury needs it.
- **Trigger 2 checked, does not fire:** the EnergyPlus translator renames zones (`ep_name`) but records `zone_id` beside each (`toEnergyPlus.ts:562`) and maps its results back by it (`energyplus.ts:96`). `byRoom` reads only the run seam's Summary.
- **Trigger 5 checked, does not fire:** no branch adds `ref` / `source_key` to `PlanRoom` or a by-room view.
- **Trigger 3 does not fire:** `copyBlock` is the one room copy and is not shared.

## Open points

1. **Independent review: pending.** See below. The brief moves to `archive/` only after it is answered.
2. **For the editor thread** (handed over; the brief's walkthrough checklist is its acceptance test): the Reference field under the room's name, with the hint; read-only "Linked record" with copy; `name · ref` wherever a room is listed, truncated with a tooltip; `duplicateAsks()` shown where the plan's other asks appear; the "Demand by room" table and "Download CSV", using `byRoom.ts` and `toCsv` unchanged, with the heading and footnote the brief gives. `setRoomRef` is the setter to call from the field.
3. **Worth knowing for the screens:**
   - A reference containing `; ` would be ambiguous inside a joined multi-room CSV cell. The rows themselves keep aligned arrays, so the table is unaffected. No format rule applies (decision 6).
   - Excel turns some text into dates (e.g. `1-2`). References like `12345-Z1-00-001` contain letters and stay text.
4. **Per-room energy by fuel:** a later engine brief, if Hartpury needs it.
5. **Housekeeping, not fixed here:** [nza-hq/nza-sim#82](https://github.com/nza-hq/nza-sim/issues/82) (`frontend/package-lock.json` behind `package.json`, so `npm ci` refuses) and [nza-hq/nza-sim#83](https://github.com/nza-hq/nza-sim/issues/83) (referee tests rewrite tracked `docs/audit/*.json` with float noise on every run). The two briefs numbered 123 stay as logged.

## Independent review (pending)

Claude Chat (not the building session) reads, on GitHub at `chris/128-room-ref`:
- `frontend/src/sim2/run/byRoom.ts`
- `frontend/src/sim2/run/__tests__/byRoom.test.ts`

It checks them against:
- **Decision 1:** plan only, joined on zone id, no engine contact.
- **Decision 4:** a zone's figures are the zone's, rooms sharing a zone are listed together, nothing is split, and the note is given.
- **Decision 5:** missing references raise nothing, and blanks stay blank.

The questions and their answers are recorded here.

| # | Question | Answer |
|---|---|---|
| — | *(awaiting review)* | |
