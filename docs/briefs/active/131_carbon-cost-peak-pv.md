# Brief 131: carbon, running cost, peak demand and solar PV

**Decision.** Linzie, 4 Dec 2026 (overnight capability round): "a hard think about calculation capabilities NZA Sim lacks",
built overnight. The coordinator assigned this one as builder B. Net Zero Advisory's core outputs are carbon, running cost,
peak electrical demand (grid connection, heat-pump electrification) and on-site PV; Simulate v2's systems engine stops at
energy by fuel and hourly electricity (`systems.ts` header: "Out of scope: carbon, renewables").

## Scope (Process rule 10)

**Module.** Systems. CLAUDE.md's Systems scope lists "fuel split, carbon … roll-ups" as in scope and "Renewables (PV, solar
thermal) — queued for a follow-up brief": this is that follow-up, for PV only (solar thermal stays out).

**Reads, never rewrites, the systems engine.** New engine files read `runSystems`' own result (its groups' and ungrouped
entries' hourly draws, by end use and fuel). `systems.ts` is not edited (builder A changes its efficiencies tonight; this
work consumes whatever hourly arrays it returns).

**Tiers.** The 15-minute run (tier 2) only, through the seam's `energyOf`. The instant monthly estimate has no systems and
is unchanged. EnergyPlus runs (Brief 123) are unchanged.

**Today's app.** Not touched: `data/carbonFactors.js`, `data/ukGridCarbonTrajectory.js` and `utils/carbonReads.js` are read
(as the named sources the "Use defaults" buttons fill from), never edited. Bridgewater's anchor is unaffected by construction.

**Backwards compatible.** One new optional document field, `energy`, no schema version bump. A document without it gives
exactly today's numbers (regression test) and shows "not stated" for carbon, cost and PV; peak demand needs no inputs and
always shows when energy shows.

## What is built

1. **Carbon** (`thermal/engine/carbon.ts`). `energy.carbon`: a named source (free text, required) and kgCO2e/kWh per fuel.
   Electricity may instead state 12 monthly factors. No hourly grid profile is bundled: no published hourly UK factor set is
   available to this work legitimately (the DESNZ set is annual; NESO's carbon-intensity API is live data, not a fixed
   published year), so hourly is not offered and the label says so. Each end use × fuel line is Σ_h draw_h × factor(month of h);
   PV self-consumption and export are their own lines (credit for export only at a stated export factor). Totals by fuel and
   end use, kgCO2e/m².
2. **Cost** (`carbon.ts`). `energy.cost`: a named source and, per fuel, a unit rate (p/kWh) and a standing charge (p/day);
   electricity may state time-of-use bands by hour instead of a single rate. The export price is stated (p/kWh) whenever PV
   exports. Standing charges are their own lines (days = hours in the weather year ÷ 24) for each fuel the building uses.
   Totals by fuel and end use, £/m².
3. **Peak demand** (`thermal/engine/peak.ts`). Building electricity and gas: the year's and each month's highest hour, kW, the
   hour it falls in, and each end use's draw in that hour (Rule 9: they sum to the peak). With PV, the grid import peak too.
   Labelled "hourly mean": a peak within the hour is not resolved.
4. **Solar PV** (`thermal/engine/pv.ts`). `energy.pv.arrays[]`: size (kWp, or area × module efficiency at STC 1,000 W/m²),
   tilt, azimuth (true north, clockwise), module type and mounting (PVWatts v5's three module types and two fixed mountings),
   system losses %, inverter efficiency %, DC/AC ratio. Method: PVWatts version 5 (Dobos 2014, NREL/TP-6A20-62641) as NREL's
   SSC `pvwattsv5` implements it (the code EnergyPlus's Generator:PVWatts calls): plane-of-array irradiance from
   `solar.ts` with the run's own options (Perez sky, apparent solar time), cover transmittance by the De Soto/Fresnel
   physical model on the beam, Fuentes (1987) cell temperature, γ temperature derate, system losses, the PVWatts part-load
   inverter curve and clipping at the AC rating. Hourly AC; self-consumed = min(AC, building electricity) each hour; export
   the rest. Net grid electricity feeds carbon and cost. **Out of scope, labelled:** overshading of the arrays, snow, soiling
   beyond the stated losses, degradation over years, batteries, trackers.
5. **Results + UI.** One block in the results panel's "Energy used" section (sim2/run): carbon, cost, peak and PV, each with its
   method and the source the inputs name; every term of a carbon or cost total as a line (Rule 9). Inputs on Systems, a
   "Carbon, cost, PV" panel, with "Use defaults" buttons that fill from named sources only (carbon: today's
   `data/carbonFactors.js`, labelled with its own stated source, or the UK grid trajectory for a stated year; PV: PVWatts v5's
   published defaults). A tariff has no default: no tariff publication is bundled, so tariffs are typed in with their source.

## Referee (written and committed before any result was looked at)

**(a) Hand calculations** (`thermal/engine/__tests__/carbonCostPv.test.ts`, named after this brief):
- Carbon: a constructed systems result (known hourly draws, two fuels, monthly electricity factors, PV export credit); every
  line and total against arithmetic done in the test. **Gate: exact (relative 1e-12).**
- Cost: flat and time-of-use electricity, gas, standing charges, export income. **Gate: exact (relative 1e-12).**
- Peak: constructed arrays with a known peak hour and end-use split. **Gate: exact.**
- PV, one clear-sky hour on the London TMYx file (St James's Park): sun position, Perez sky diffuse, ground reflection, cover
  transmittance, DC and AC worked by hand in the test from the published formulas (not by calling the engine's helpers).
  **Gate: POA within 0.5 %, AC within 0.5 % given the engine's cell temperature; DC/AC chain exact given POA and cell
  temperature.**
- Fuentes cell temperature at the INOCT condition (800 W/m², 20 °C, 1 m/s at the module, held until steady): **gate within
  1 K of the stated INOCT (45 °C open rack, 49 °C roof mount).**
- PV, annual: kWp × annual POA irradiation × (1 − losses) × η_inv × (1 + γ (T̄_cell − 25)) × (beam-weighted cover
  transmittance), with T̄_cell the irradiance-weighted mean cell temperature. **Gate: within 3 % of the engine's annual AC.**

**(b) EnergyPlus 25.2** (`scripts/131_pv_referee.mts`, London TMYx, 1 time step an hour so no weather interpolation):
- Generator:PVWatts (TiltAzimuth geometry, no shading) with ElectricLoadCenter:Inverter:PVWatts, for three arrays:
  S1 south 180°, tilt 35°, standard, open rack, 10 kWp; E1 east 90°, tilt 15°, premium, roof mount, 5 kWp, DC/AC 1.2;
  W1 west 270°, tilt 90°, thin film, roof mount, 3 kWp. Losses 14 %, inverter 96 %, DC/AC 1.1 unless stated. One inverter per
  array (three load centres), so each array's AC is its own.
  **Gates (each array): annual AC within 3 %; each month whose EnergyPlus output is at least 3 % of the year within 5 %
  (other months reported, not gated); hourly AC over hours where either produces, mean bias within 2 % and CV(RMSE) within
  15 % (ASHRAE Guideline 14 allows 30 % hourly for calibration; 15 % is tighter).**
- Plane-of-array isolation: the same three planes as Shading:Site:Detailed surfaces with Generator:Photovoltaic +
  PhotovoltaicPerformance:Simple (fixed efficiency), reporting "Surface Outside Face Incident Solar Radiation Rate per Area";
  our `solar.ts` POA (run options) against it. **Gate: annual POA within 2 % per plane.** This quantifies the share of any
  AC gap that is irradiance (EnergyPlus's own Perez and sun position vs `solar.ts`) rather than the PV chain.
- Any miss is diagnosed with instrumentation (POA, cell temperature, DC, AC hour by hour) and recorded with its magnitude.
  No coefficient is adjusted to match.

**Regression.** A document without `energy` gives identical systems figures (EUI, end uses, by fuel, hourly lines) and the new
block reports carbon, cost and PV as not stated. The full thermal suite and the typecheck pass.

## Parts

1. This brief (committed first).
2. Schema: `ModelDocument.energy` optional (carbon, cost, pv), validated; refusals named by path.
3. Engine: `pv.ts`, `carbon.ts`, `peak.ts` + hand-calc tests.
4. Seam + results block (+ regression test).
5. Systems step inputs (plan pass-through and a panel).
6. EnergyPlus referee script, `docs/audit/131/referee.md`.
7. Example building, STATUS.md, PR.

## Deliverables

- `docs/audit/131/referee.md` with the numbers and the gates, pass or fail.
- STATUS.md entry in the closing commit.
