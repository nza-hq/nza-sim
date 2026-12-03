/**
 * Blinds people close (3 Dec 2026, Linzie 3 Dec 22:15: "can we calculate overheating"; the extended office's old core
 * failed TM52 in 27 of 28 rooms with no way to draw down its blinds). One shared read for the hourly run, the instant
 * estimate and the EnergyPlus translator, so the three cannot drift (Rule 11).
 *
 * An interior blind or shade (roller blind, curtain) on a window's inside face, after EnergyPlus's InteriorShade
 * (WindowMaterial:Shade + WindowShadingControl), closed in any hour the sun on the window (beam + diffuse, after
 * overhangs and fins) is above a stated W/m² (EnergyPlus's OnIfHighSolarOnWindow). Every figure is stated; none filled.
 *
 * Optics with the blind closed, per W of sun through the glass (the glass's own diffuse optics from inside, t_dif /
 * r_dif / a_dif, as EnergyPlus's glass–shade multiple reflection takes them for a diffusing shade):
 *   - back out through the glass:      ρ_sh · t_dif / (1 − ρ_sh · r_dif)
 *   - absorbed in the glass on its way: ρ_sh · a_dif / (1 − ρ_sh · r_dif)
 *   - the rest stays in the room (through the blind, or absorbed in it and given to the room), as diffuse solar: a
 *     closed blind lets no beam reach the floor.
 * Not modelled (labelled): the blind's own long-wave and the air between blind and glass (EnergyPlus works the shade's
 * temperature); a closed blind changes no U-value here.
 */
export interface Blind {
  position: 'interior'
  /** Solar transmittance of the blind fabric, 0..1. */
  solar_transmittance: number
  /** Solar reflectance of the blind fabric (its window side), 0..1. */
  solar_reflectance: number
  /** Closed when the sun on the window is above this, W/m². */
  closes_above_w_per_m2: number
}

export class BlindError extends Error {
  constructor(message: string, readonly path: string) { super(`${path}: ${message}`) }
}

export function checkBlind(b: Blind, path: string): void {
  if (b.position !== 'interior') throw new BlindError("only 'interior' blinds are modelled", `${path}.position`)
  for (const k of ['solar_transmittance', 'solar_reflectance'] as const) {
    const v = b[k]
    if (!(Number.isFinite(v) && v >= 0 && v <= 1)) throw new BlindError('required, 0 to 1', `${path}.${k}`)
  }
  if (b.solar_transmittance + b.solar_reflectance > 1 + 1e-9) throw new BlindError('transmittance and reflectance add to more than 1', path)
  if (!(Number.isFinite(b.closes_above_w_per_m2) && b.closes_above_w_per_m2 >= 0)) throw new BlindError('required, W/m² (0 or more)', `${path}.closes_above_w_per_m2`)
}

/** Shares of the sun through the glass that go back out, and into the glass, with the blind closed. */
export function blindOptics(b: Blind, glass: { t_dif: number; r_dif: number; a_dif: number }): { out: number; glass: number } {
  const d = 1 - b.solar_reflectance * glass.r_dif
  return { out: (b.solar_reflectance * glass.t_dif) / d, glass: (b.solar_reflectance * glass.a_dif) / d }
}

/** Closed this hour: the sun on the window (W/m², after overhangs and fins) above the blind's threshold. */
export const blindClosed = (b: Blind, incident_w_per_m2: number) => incident_w_per_m2 > b.closes_above_w_per_m2
