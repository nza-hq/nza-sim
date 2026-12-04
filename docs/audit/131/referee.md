# Brief 131 referee: carbon, cost, peak demand and solar PV

Gates were written in `docs/briefs/active/131_carbon-cost-peak-pv.md` and committed (de1a7a1) before any code or result.
Nothing was adjusted after a result was seen. Every gate passed at the first run.

## (a) Hand calculations

`frontend/src/thermal/engine/__tests__/carbonCostPv.test.ts` (14 tests).

| Check | What | Gate | Result |
|---|---|---|---|
| Carbon, annual factors | gas heating 7,440 kWh, lighting 17,520 kWh, small power 2,920 kWh, a 3 kWh heat-pump hour; PV 912.5 kWh used on site, 1,825 kWh exported at 0.1 kg/kWh | exact (1e-12) | pass |
| Carbon, monthly factors | Σ_month days × kWh/day × factor_m, worked by month (not by hour) | exact | pass |
| Carbon refusals | missing gas factor and export credit named by path; an unused oil factor listed as not used | — | pass |
| Cost, time of use | 0–7 h at 8 p, 7–24 h at 25 p; gas 6 p; standing 50 p and 30 p a day × 365; PV saving at 25 p; export at 15 p | exact | pass |
| Cost, flat | (17,520 + 2,920 + 3) × 24.5 p + 7,440 × 6.2 p + 365 × 91 p | exact | pass |
| Cost refusals | overlapping band, a band gap ("7:00 to 8:00 has no rate"), missing gas tariff, missing export price | — | pass |
| Peak | 5 kW on 15 Jan 07:00–08:00 = heat pump 3 + lighting 2; February 3 kW first at 09:00–10:00; gas 10 kW; grid import after PV | exact | pass |
| PV clear-sky hour | Denver TMY3 (committed), 15 June 11:00–12:00, DNI 985, DHI 84 W/m²; south 35°, 10 kWp standard, open rack. POA by hand (Cooper, equation of time, Perez 1990 table, ground 0.2): **1033.507** W/m²; engine **1033.505** | POA within 0.5 % | pass (−0.0002 %) |
| | AC by hand (Fresnel cover n 1.526, PVWatts DC and inverter) at the engine's cell temperature 52.08 °C: **7456.19** W; engine **7456.17** W | AC within 0.5 % | pass (−0.0002 %) |
| | DC and AC chain given the engine's POA and cell temperature | exact | pass |
| Fuentes at INOCT | 800 W/m², 20 °C, 1 m/s at the module, held 48 h: open rack **45.000** °C (rated 45), roof mount **49.000** °C (rated 49) | within 1 K | pass |
| PV annual | kWp × POA 2,004.1 kWh/m² × 0.86 × 0.96 × (1 − 0.0047 (33.27 − 25)) × (1 − 1.34 % cover) = **15,689** kWh; engine **15,642** kWh | within 3 % | pass (−0.30 %) |

The hour-by-hour hand calculation uses the committed Denver file, not London, so the test runs from a fresh checkout (EPW
files are never committed). London is the EnergyPlus referee's weather.

## (b) EnergyPlus 25.2.0-cf7368216c

`scripts/131_pv_referee.mts`, London Wea Ctr St James Park ISD-TMYx (sha256 0f082af3…776f), 1 time step an hour, shading
updated every time step. Output: `docs/audit/131/02_energyplus.json`. One warning (detached shading ignored under
MinimalShadowing: the planes are only there to carry the POA output); no severe errors.

Generator:PVWatts (TiltAzimuth, unshaded) with ElectricLoadCenter:Inverter:PVWatts, one load centre per array; our engine
with the run's own solar options (Perez sky, apparent solar time, actual day, albedo 0.2; the EPW states albedo 0.2 every hour).

| Array | Annual AC: ours / EnergyPlus | Gate 3 % | Worst gated month | Gate 5 % | Hourly bias / CV(RMSE) | Gates 2 % / 15 % | POA vs EnergyPlus surface | Gate 2 % |
|---|---|---|---|---|---|---|---|---|
| S1 south 35°, 10 kWp standard, open rack | 12,770.1 / 12,774.3 kWh (−0.03 %) | pass | Nov +0.49 % | pass | −0.03 % / 0.44 % | pass | 1,642.4 / 1,642.6 kWh/m² (−0.02 %) | pass |
| E1 east 15°, 5 kWp premium, roof, DC/AC 1.2 | 4,915.6 / 4,938.5 kWh (−0.46 %) | pass | Oct −1.82 % | pass | −0.46 % / 0.96 % | pass | 1,264.0 / 1,269.0 (−0.40 %) | pass |
| W1 west 90°, 3 kWp thin film, roof | 2,023.0 / 2,022.0 kWh (+0.05 %) | pass | Oct +0.39 % | pass | +0.05 % / 0.94 % | pass | 861.4 / 860.6 (+0.09 %) | pass |

Gated months: those with at least 3 % of EnergyPlus's year (S1: Jan–Nov; E1: Feb–Oct; W1: Feb–Oct). Every month of every
array, gated or not, is within 1.9 % (E1 October −1.82 %, February −1.59 %).

**Where the small gap is (instrumentation, not mechanism).** DC differs from EnergyPlus by the same fraction as AC on each
array (S1 −0.04 %, E1 −0.46 %, W1 +0.05 %), and the irradiance-weighted cell temperatures agree to 0.04 K (S1 34.88 vs
34.91 °C; E1 33.84 vs 33.88; W1 29.81 vs 29.82). So the gap is in the plane-of-array irradiance, not the PV chain: E1's POA is
0.44 % below EnergyPlus PVWatts' own POA (1,264.0 vs 1,269.6 kWh/m²) and 0.40 % below EnergyPlus's surface POA. Both
EnergyPlus figures use their own sun position (SSC's Michalsky algorithm for PVWatts; EnergyPlus's for the surface) and our
`solar.ts` uses Cooper's declination; the east-facing low tilt is the plane most sensitive to the sun's morning position,
and the gap is largest in the shoulder months (Feb, Oct). Not adjusted.

## Regression

`frontend/src/sim2/run/__tests__/accounts131.test.ts` on the Bridgewater anchor (per storey, Denver): a document without
`energy` parses with no field added, and adding `energy` leaves every systems figure (EUI, end uses, by fuel, systems,
hourly lines, building demand) identical. Rule 9 integrand against display: carbon and cost lines carry every end-use kWh;
PV used on site + exported = AC; grid import = electricity − PV used; peak lines sum to the peak.

## Not refereed

Carbon factors' values and tariffs are inputs: the referee checks the arithmetic, not the figures. Review M1 (after this report): "Use today's factors" now fills only electricity 0.207 (DESNZ 2024 grid generation, excluding T&D losses and well-to-tank) and gas 0.183 (gross CV, excluding well-to-tank), labelled as such; the other fuels' values are not filled. Those two
come from `data/carbonFactors.js` as that file states them (DESNZ 2024); this work could not reach gov.uk to check
them against the publication (blocked from the build container) — see the open items in the final report.
