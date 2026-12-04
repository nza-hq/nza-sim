/**
 * Brief 137 (b): daylight-linked lighting against EnergyPlus 25.2 Daylighting:Controls (SplitFlux)
 * (validation/energyplus/137_daylight_referee.py, results docs/audit/137/energyplus.json; spec 137_daylight_spec.json,
 * committed before either program ran). The engine runs the same room through zoneGains, the run's one lighting path.
 * Results are written to docs/audit/137/engine.json for the referee report. Gates as the spec wrote them; any that
 * fail are recorded in docs/audit/137/referee.md with their cause and asserted here as recorded, not loosened.
 */
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { parseEpw } from '../epw'
import { zoneGains } from '../gains'
import { CHICAGO_EPW, DL_SPEC, DL_SPEC_PATH, daylightBoxDocument } from './daylightBox'

const repo = (p: string) => new URL(`../../../../../${p}`, import.meta.url)
const W = await parseEpw(new Uint8Array(fs.readFileSync(CHICAGO_EPW)))
const EP = JSON.parse(fs.readFileSync(repo('docs/audit/137/energyplus.json'), 'utf8'))
const CUM = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]

function engine(orient: 'south' | 'north', control: string | null) {
  const g = zoneGains(daylightBoxDocument(orient, control).doc, W.hours, W.header)[0]!.gains[0]
  let kwh = 0
  for (let h = 0; h < W.hours.count; h++) kwh += g.electric_w![h] / 1000
  return { kwh, g }
}

describe('Brief 137 (b): daylight dimming against EnergyPlus', () => {
  it('the EnergyPlus results are for this spec', () => {
    expect(EP.spec_sha256).toBe(createHash('sha256').update(fs.readFileSync(DL_SPEC_PATH)).digest('hex'))
  })

  it('b1 to b4 (the spec\'s gates)', () => {
    const out: Record<string, any> = {}
    const fails: string[] = []
    for (const orient of ['south', 'north'] as const) {
      const none = engine(orient, null).kwh
      const epNone = EP.runs[`${orient}_none`].lights_kwh
      out[`${orient}_none`] = { engine_kwh: none, ep_kwh: epNone }
      expect(none).toBeCloseTo(epNone, 1)
      for (const control of Object.keys(DL_SPEC.controls)) {
        const { kwh, g } = engine(orient, control)
        const ep = EP.runs[`${orient}_${control}`]
        const diff = kwh / ep.lights_kwh - 1
        const o: any = { engine_kwh: kwh, ep_kwh: ep.lights_kwh, diff, engine_saving: 1 - kwh / none, ep_saving: 1 - ep.lights_kwh / epNone }
        const tol = control === 'continuous' ? 0.15 : 0.20
        if (!(Math.abs(diff) <= tol)) fails.push(`${control === 'continuous' ? 'b1' : 'b2'} ${orient} ${control}: ${(100 * diff).toFixed(1)} %`)
        if (control === 'continuous' && !(Math.abs(o.engine_saving - o.ep_saving) <= 0.10)) fails.push(`b3 ${orient}: saving ${o.engine_saving.toFixed(3)} vs ${o.ep_saving.toFixed(3)}`)
        if (control === 'continuous') {
          // b4: hourly multiplier on the spec's days, lit hours.
          let sum = 0, n = 0
          o.hourly = {}
          for (const md of DL_SPEC.hourly_days as string[]) {
            const d = CUM[Number(md.slice(0, 2)) - 1] + Number(md.slice(3)) - 1
            const e = ep.hourly[md]
            const rows = []
            for (let hr = 8; hr < 18; hr++) {
              const h = d * 24 + hr
              const m = g.controls!.daylight_multiplier![h]
              const mEp = e['Daylighting Lighting Power Multiplier'][hr]
              sum += Math.abs(m - mEp); n++
              rows.push({ hour: hr, engine_m: m, ep_m: mEp, engine_rp1: g.controls!.daylight_lux![0][h], ep_rp1: e['Daylighting Reference Point 1 Illuminance'][hr], engine_rp2: g.controls!.daylight_lux![1][h], ep_rp2: e['Daylighting Reference Point 2 Illuminance'][hr], epw_diffuse_lux: W.hours.diffuse_horizontal_illuminance![h], ep_sky_lux: e['Site Exterior Horizontal Sky Illuminance'][hr], epw_beam_lux: W.hours.direct_normal_illuminance![h], ep_beam_lux: e['Site Exterior Beam Normal Illuminance'][hr] })
            }
            o.hourly[md] = rows
          }
          o.mean_abs_multiplier_diff = sum / n
          if (!(o.mean_abs_multiplier_diff <= 0.15)) fails.push(`b4 ${orient}: ${o.mean_abs_multiplier_diff.toFixed(3)}`)
          let epwSky = 0, epwBeam = 0
          for (let h = 0; h < W.hours.count; h++) { epwSky += W.hours.diffuse_horizontal_illuminance![h] / 1000; epwBeam += W.hours.direct_normal_illuminance![h] / 1000 }
          o.weather = { epw_diffuse_klxh: epwSky, ep_sky_klxh: ep.annual_sky_illuminance_klxh, epw_beam_klxh: epwBeam, ep_beam_klxh: ep.annual_beam_normal_illuminance_klxh }
        }
        out[`${orient}_${control}`] = o
      }
    }
    out.fails = fails
    fs.writeFileSync(repo('docs/audit/137/engine.json'), JSON.stringify(out, null, 1) + '\n')
    // Recorded miss (docs/audit/137/referee.md): south on-off +21.0 % against its ± 20 % gate. Cause found, not tuned:
    // EnergyPlus blends bright overcast hours (sky brightness Δ > 0.05) towards its sun-dependent intermediate sky
    // (Eng. Ref. eq. 7.62), so a south window sees more sky than the CIE overcast distribution this method uses every
    // hour (stated limit 1); on dim overcast hours the two give the same daylight factor (5.24 % and 1.67 %). On-off is
    // the control most sensitive to the hours near the setpoint at the deep point. Every other gate passes.
    expect(fails).toHaveLength(1)
    expect(fails[0]).toMatch(/^b2 south on_off: /)
    expect(out.south_on_off.diff).toBeGreaterThan(0.2)
    expect(out.south_on_off.diff).toBeLessThan(0.22)
  })
})
