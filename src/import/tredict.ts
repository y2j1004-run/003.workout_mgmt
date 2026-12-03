// Reads the file Claude makes from Tredict (garmin → Tredict → Claude connector → this file).
// The file is JSON: { format: "tredict-export/1", exportedAt, activities: "<Tredict activity-list CSV>",
// sleep: { "YYYYMMDD": seconds } }. Activities become the same shape as a Garmin Connect CSV row, so
// they merge exactly like a Garmin import; sleep becomes nights with only a total (no stages).

import type { SleepNight } from '../shealth/shealth'
import { parseCsv, type GarminActivity, type GarminKind } from './garminCsv'

export const TREDICT_FORMAT = 'tredict-export/1'

export interface TredictExport {
  exportedAt?: string
  activities: GarminActivity[]
  sleep: SleepNight[]
}

/** Tredict sport / sub sport → the activity type Garmin Connect writes, and how the app treats it. */
function typeOf(sport: string, sub: string): { type: string; kind: GarminKind } {
  if (sport === 'running') {
    if (sub === 'treadmill') return { type: 'Treadmill Running', kind: 'run' }
    if (sub === 'trail') return { type: 'Trail Running', kind: 'run' }
    if (sub === 'track') return { type: 'Track Running', kind: 'run' }
    return { type: 'Running', kind: 'run' }
  }
  if (sub === 'walking' || sub === 'speed_walking') return { type: 'Walking', kind: 'walk' }
  if (sub === 'hiking' || sub === 'mountaineering') return { type: 'Hiking', kind: 'walk' }
  if (sub === 'strength_training') return { type: 'Strength Training', kind: 'strength' }
  const name = (sub && sub !== 'generic' ? sub : sport).replace(/_/g, ' ')
  return { type: name.charAt(0).toUpperCase() + name.slice(1), kind: 'other' }
}

/** "2026-12-02T21:30:58.155Z" in "Etc/GMT-9" → "2026-12-03 06:30:58" (the watch's local time). */
export function localTime(utc: string, timeZone?: string): string {
  const d = new Date(utc)
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(d)
    const p = Object.fromEntries(parts.map((x) => [x.type, x.value]))
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`
  } catch {
    // unknown zone name: Korea time
    return new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 19).replace('T', ' ')
  }
}

const num = (v?: string) => {
  if (!v || !v.trim()) return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

export function parseTredictActivities(csv: string): GarminActivity[] {
  const rows = parseCsv(csv.trim())
  const header = (rows.shift() ?? []).map((h) => h.trim())
  const col = (name: string) => header.indexOf(name)
  const at = (r: string[], name: string) => (col(name) === -1 ? undefined : r[col(name)]?.trim())
  const out: GarminActivity[] = []
  for (const r of rows) {
    const utc = at(r, 'date')
    if (!utc || !/^\d{4}-\d{2}-\d{2}T/.test(utc)) continue
    const start = localTime(utc, at(r, 'timezone'))
    const { type, kind } = typeOf(at(r, 'sportType') ?? '', at(r, 'subSportType') ?? '')
    const meters = num(at(r, 'summary.distance'))
    const dur = num(at(r, 'summary.duration')) ?? num(at(r, 'summary.durationTotal'))
    const round = (n?: number) => (n == null ? undefined : Math.round(n))
    out.push({
      date: start.slice(0, 10),
      startTime: start,
      type,
      kind,
      title: at(r, 'title') || at(r, 'notes') || undefined,
      distanceKm: meters ? Math.round(meters / 10) / 100 : 0,
      durationSec: round(dur),
      avgHr: round(num(at(r, 'summary.heartrate'))),
      maxHr: round(num(at(r, 'summary.heartrateMax'))),
      cadence: kind === 'run' ? round(num(at(r, 'summary.cadence'))) : undefined,
      ascentM: round(num(at(r, 'summary.altitude.ascent'))),
      calories: round(num(at(r, 'summary.calories'))),
    })
  }
  return out.sort((a, b) => a.startTime.localeCompare(b.startTime))
}

export function parseTredictSleep(sleep: Record<string, number>): SleepNight[] {
  return Object.entries(sleep)
    .filter(([d, s]) => /^\d{8}$/.test(d) && s > 0)
    .map(([d, s]) => {
      const date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`
      const minutes = Math.round(s / 60)
      return {
        date,
        start: '',
        end: '',
        minutes,
        awake: 0,
        light: 0,
        deep: 0,
        rem: 0,
        source: 'Tredict',
      }
    })
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** undefined when the text isn't a Tredict export file. */
export function parseTredictExport(text: string): TredictExport | undefined {
  let data: unknown
  try {
    data = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    return undefined
  }
  const d = data as {
    format?: string
    exportedAt?: string
    activities?: string
    sleep?: Record<string, number>
  }
  if (!d || d.format !== TREDICT_FORMAT) return undefined
  return {
    exportedAt: d.exportedAt,
    activities: typeof d.activities === 'string' ? parseTredictActivities(d.activities) : [],
    sleep: d.sleep && typeof d.sleep === 'object' ? parseTredictSleep(d.sleep) : [],
  }
}
