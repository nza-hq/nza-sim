/**
 * Brief 105 Part 4: the weather the seam runs on. Never a silent default (brief decision 4): the person chooses a
 * file, and the panel shows which file and which station.
 *
 * Two sources:
 * - **A local EPW**, read in the browser and never uploaded (`weatherFromBytes`).
 * - **The organisation's own files** in NZA Sim (dev)'s private `weather` bucket, `<org id>/<name>.epw`
 *   (supabase/migrations/0006_weather_bucket.sql: readable by the organisation's members only). An admin or editor
 *   can save a local file there (0007_weather_upload.sql: new files only, never replaced).
 *
 * No EPW is committed to the repo: Climate.OneBuilding states no open licence (docs/audit/105/00_reconnaissance.md).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { parseEpw } from '../../thermal/engine/epw'
import { morphEpw, MORPH_METHOD, type ChangeFactors } from '../../thermal/engine/morph'
import type { Weather } from '../../thermal/engine/types'

/**
 * Brief 139: future weather. Either the file morphed by stated change factors (thermal/engine/morph.ts; the bytes the
 * run and EnergyPlus read are the morphed EPW), or a file the person states is already future weather (a CIBSE TM49
 * DSY or TRY, which are EPW format and load as any EPW). Null: the file as it is.
 */
export type FutureWeather =
  | { kind: 'morphed'; method: typeof MORPH_METHOD; base_file: string; base_sha256: string; factors: ChangeFactors; notes: string[] }
  | { kind: 'stated'; stated: string }

export interface WeatherChoice {
  weather: Weather
  /** The file's name, as the person sees it. */
  file_name: string
  /** The station, from the EPW's own header. */
  station: string
  sha256: string
  source: 'local' | 'organisation'
  /** Brief 139: how this is future weather; null or absent for the file as it is. Its label: weatherLabel(choice). */
  future?: FutureWeather | null
}

/** Brief 139: the one label of the weather a result was worked out on (Rule 11: read only through here). */
export function weatherLabel(w: { file_name: string; future?: FutureWeather | null }): string {
  const { file_name, future } = w
  if (!future) return `weather: ${file_name}`
  if (future.kind === 'stated') return `weather: ${file_name} (future weather file: ${future.stated})`
  const f = future.factors
  return `weather: ${file_name} morphed by ${f.source.trim()}, ${f.scenario.trim()}, ${f.period.trim()}`
}

/**
 * Brief 139: a future year from an EPW's bytes and stated change factors. Returns the morphed EPW's bytes (what every
 * tier reads) and the record to send with them. Throws MorphError (named by path) or EpwError.
 */
export async function morphedWeatherBytes(bytes: Uint8Array, file_name: string, factors: ChangeFactors): Promise<{ bytes: Uint8Array; future: FutureWeather }> {
  const base = await parseEpw(bytes)
  const { text, morph } = await morphEpw(bytes, factors)
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff  // latin-1, as read
  return { bytes: out, future: { kind: 'morphed', method: MORPH_METHOD, base_file: file_name, base_sha256: base.sha256, factors, notes: morph.notes } }
}

export const BUCKET = 'weather'

/** Reads an EPW's bytes; throws the parser's own message (EpwError) when the file is not an hourly EPW. */
export async function weatherFromBytes(bytes: Uint8Array, file_name: string, source: WeatherChoice['source'], future: FutureWeather | null = null): Promise<WeatherChoice> {
  if (future?.kind === 'stated' && !future.stated.trim()) throw new Error('say what this future weather file is (for example its CIBSE TM49 name)')
  const weather = await parseEpw(bytes)
  const h = weather.header
  const station = [h.city, h.region, h.country].filter((s) => s && s !== '-').join(', ') + (h.wmo ? ` (WMO ${h.wmo})` : '')
  return { weather, file_name, station, sha256: weather.sha256, source, future }
}

/** The EPW files in the organisation's folder. */
export async function listOrganisationWeather(supabase: SupabaseClient, orgId: string): Promise<string[]> {
  const { data, error } = await supabase.storage.from(BUCKET).list(orgId, { limit: 100, sortBy: { column: 'name', order: 'asc' } })
  if (error) throw new Error(error.message)
  return (data ?? []).map((f) => f.name).filter((n) => n.toLowerCase().endsWith('.epw'))
}

/** One of the organisation's EPW files, downloaded and read. */
export async function weatherFromOrganisation(supabase: SupabaseClient, orgId: string, name: string): Promise<WeatherChoice> {
  const { data, error } = await supabase.storage.from(BUCKET).download(`${orgId}/${name}`)
  if (error || !data) throw new Error(error?.message ?? 'The weather file could not be downloaded.')
  return weatherFromBytes(new Uint8Array(await data.arrayBuffer()), name, 'organisation')
}

/** A file name the bucket's policy accepts: letters, digits, dot, dash and underscore, ending .epw. */
export function organisationFileName(name: string): string {
  const base = name.replace(/\.epw$/i, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 110) || 'weather'
  return `${base}.epw`
}

/** Saves a local EPW to the organisation's folder (admins and editors). Never replaces a file of the same name. */
export async function saveToOrganisation(supabase: SupabaseClient, orgId: string, bytes: Uint8Array, name: string): Promise<string> {
  await parseEpw(bytes)  // only a file the engine can read is saved
  const file = organisationFileName(name)
  const { error } = await supabase.storage.from(BUCKET).upload(`${orgId}/${file}`, new Blob([bytes as BlobPart]), { upsert: false, contentType: 'text/plain' })
  if (error) throw new Error(/exist|duplicate/i.test(error.message) ? `your organisation already has a file called ${file}` : error.message)
  return file
}
