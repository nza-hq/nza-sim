/**
 * Brief 136: the sun on each facade past the neighbouring blocks, trees and the building's own wings, as the run worked
 * it out (results.obstructions, read once in the seam's summary). Shown with its method label; nothing is computed here.
 */
import type { Summary } from './seam'

export default function Overshading({ o }: { o: NonNullable<Summary['obstructions']> }) {
  const what = [o.self_shading ? "the building's own wings" : null, o.blocks ? `${o.blocks} neighbouring block${o.blocks === 1 ? '' : 's'}` : null,
    o.trees.length ? `${o.trees.length} tree${o.trees.length === 1 ? '' : 's'} (stated transmittance ${o.trees.map((t) => `${t.transmittance_summer} summer / ${t.transmittance_winter} winter`).join(', ')})` : null].filter(Boolean).join(', ')
  return (
    <div className="rp-hb">
      <p className="rp-hb-for">Sun on each facade, shaded by {what || 'nothing stated'}</p>
      <table className="rp-table">
        <thead><tr><th>Facade</th><th>m²</th><th>Direct sun reaching it</th><th>Sky it sees</th></tr></thead>
        <tbody>
          {o.facades.map((f) => (
            <tr key={f.facade}><td>{f.facade}</td><td>{Math.round(f.area_m2)}</td><td>{f.beam_sunlit_pct.toFixed(0)} %</td><td>{f.sky_view_pct.toFixed(0)} %</td></tr>
          ))}
        </tbody>
      </table>
      <ul className="rp-est-notes">
        <li>{o.method}. {o.grid}. Direct sun: the year's beam on the facade with the obstructions ÷ without; sky: the share of the open sky's diffuse light and long-wave view left.</li>
        <li>Windows: the model does not say where a window sits along its wall, so each window is taken as spread along the whole wall and gets the wall's shading. This was the largest difference from EnergyPlus in the check: for an L-shaped building shading itself, the main room's cooling fell 639 kWh here against 328 kWh in EnergyPlus. Where a wing or neighbour shades only part of a wall, a window's own sun can be some way off.</li>
        {o.not_placed.map((n) => <li key={n.path}>Not placed, so unshaded: {n.what}</li>)}
      </ul>
    </div>
  )
}
