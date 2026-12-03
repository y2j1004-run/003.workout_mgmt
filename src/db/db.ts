import Dexie, { type EntityTable } from 'dexie'
import type { GarminActivity } from '../import/garminCsv'
import { applyGarmin, mergeGarmin, pairByDistance, sameRun, type GarminMergeStats } from '../import/mergeGarmin'
import type { Activity, DayEntry, Feeling, RaceEdits } from '../import/parseLog'
import { mergeRecord, type InBodyRecord } from '../inbody/inbody'
import type { NutritionDay, ShealthFile, SleepNight, StepDay } from '../shealth/shealth'

export interface StoredDay extends DayEntry {
  savedAt: number
}

export interface Shoe {
  name: string
  /** distance run before this app started tracking the shoe */
  initialKm: number
  retired: boolean
  createdAt: number
}

// All health data lives only in this browser's IndexedDB.
export interface Meta {
  key: string
  value: unknown
}

export const db = new Dexie('workout-mgmt') as Dexie & {
  days: EntityTable<StoredDay, 'date'>
  shoes: EntityTable<Shoe, 'name'>
  meta: EntityTable<Meta, 'key'>
  inbody: EntityTable<InBodyRecord, 'date'>
  sleep: EntityTable<SleepNight, 'date'>
  nutrition: EntityTable<NutritionDay, 'date'>
  steps: EntityTable<StepDay, 'date'>
}

db.version(1).stores({ days: 'date' })
db.version(2).stores({ days: 'date', shoes: 'name' })
db.version(3).stores({ days: 'date', shoes: 'name', meta: 'key' })
db.version(4).stores({ days: 'date', shoes: 'name', meta: 'key', inbody: 'date' })
// Samsung Health imports: one row per night / day
db.version(5).stores({ days: 'date', shoes: 'name', meta: 'key', inbody: 'date', sleep: 'date', nutrition: 'date', steps: 'date' })

/** Saves what was read from Samsung Health files; a date already stored is replaced by the newer export. */
export async function saveShealth(files: ShealthFile[]): Promise<{ sleep: number; nutrition: number; steps: number }> {
  const sleep = files.flatMap((f) => f.sleep ?? [])
  const nutrition = files.flatMap((f) => f.nutrition ?? [])
  const steps = files.flatMap((f) => f.steps ?? [])
  await db.transaction('rw', db.sleep, db.nutrition, db.steps, async () => {
    await db.sleep.bulkPut(sleep)
    await db.nutrition.bulkPut(nutrition)
    await db.steps.bulkPut(steps)
  })
  return { sleep: sleep.length, nutrition: nutrition.length, steps: steps.length }
}

/**
 * Saves nights that only have a total (from Tredict). A night already stored with sleep stages
 * (from Samsung Health) is kept, since it says more.
 */
export async function saveSleepTotals(nights: SleepNight[]): Promise<{ added: number; updated: number; kept: number }> {
  return db.transaction('rw', db.sleep, async () => {
    const existing = await db.sleep.bulkGet(nights.map((n) => n.date))
    const put: SleepNight[] = []
    let added = 0
    let updated = 0
    let kept = 0
    nights.forEach((n, i) => {
      const old = existing[i]
      if (old && old.light + old.deep + old.rem > 0) {
        kept++
        return
      }
      if (old) updated++
      else added++
      put.push(n)
    })
    await db.sleep.bulkPut(put)
    return { added, updated, kept }
  })
}

/** Saves InBody measurements, combining with what is stored for the same date. */
export async function saveInBody(records: InBodyRecord[]): Promise<{ added: number; updated: number }> {
  return db.transaction('rw', db.inbody, async () => {
    let added = 0
    let updated = 0
    for (const r of records) {
      const existing = await db.inbody.get(r.date)
      await db.inbody.put(mergeRecord(existing, r))
      if (existing) updated++
      else added++
    }
    return { added, updated }
  })
}

/**
 * Saves days read from the text log. A day that already exists is replaced, but what was
 * entered in the app survives: runs added in the app, and shoes picked for a run of the same distance.
 */
export async function saveDays(days: DayEntry[]): Promise<{ added: number; replaced: number }> {
  const old = new Map((await db.days.bulkGet(days.map((d) => d.date))).filter((d) => !!d).map((d) => [d.date, d]))
  const savedAt = Date.now()
  await db.transaction('rw', db.days, db.shoes, async () => {
    await db.days.bulkPut(days.map((d) => ({ ...mergeAppEdits(d, old.get(d.date)), savedAt })))
    await ensureShoes(days.flatMap((d) => d.activities.map((a) => a.shoe)))
  })
  // ask the browser not to evict our data when storage runs low
  await navigator.storage?.persist?.().catch(() => false)
  return { added: days.length - old.size, replaced: old.size }
}

/** Carries what the app added to a day (shoes, app and watch runs) over to the freshly imported log entry. */
function mergeAppEdits(next: DayEntry, prev?: DayEntry): DayEntry {
  if (!prev) return next
  const fromLog = prev.activities.filter((p) => !p.source)
  const activities: Activity[] = next.activities.map((a, i) => {
    const before = fromLog[i]
    if (!before || !sameRun(before.appEdits?.logDistanceKm ?? before.distanceKm, a.distanceKm)) return a
    const carried = { ...a, shoe: a.shoe ?? before.shoe, garmin: before.garmin, durationSec: a.durationSec ?? before.durationSec, paceSecPerKm: a.paceSecPerKm ?? before.paceSecPerKm }
    const edited = before.appEdits ? applyRaceEdits(carried, before.appEdits) : carried
    applyGarmin(edited)
    return edited
  })
  // a watch run that now also appears in the log joins that run instead of being counted twice
  const extras = prev.activities.filter((p) => p.source)
  const watch = extras.filter((e) => e.source === 'garmin' && !e.deleted)
  const open = activities.filter((a) => !a.garmin && !a.source && !a.deleted)
  const joined = new Set<Activity>()
  for (const [wi, oi] of pairByDistance(
    watch.map((w) => w.distanceKm),
    open.map((a) => a.distanceKm),
  )) {
    const w = watch[wi]
    Object.assign(open[oi], { garmin: w.garmin, shoe: open[oi].shoe ?? w.shoe, theme: open[oi].theme ?? w.theme })
    applyGarmin(open[oi])
    joined.add(w)
  }
  activities.push(...extras.filter((e) => !joined.has(e)))
  return { ...next, activities }
}

/** Applies the user's corrections and recomputes pace from the race (or run) distance. */
export function applyRaceEdits(a: Activity, edits: RaceEdits): Activity {
  const next: Activity = { ...a, appEdits: { ...a.appEdits, ...edits } }
  if (edits.distanceKm !== undefined && edits.distanceKm !== a.distanceKm) {
    if (!a.source && next.appEdits!.logDistanceKm === undefined) next.appEdits!.logDistanceKm = a.distanceKm
    next.distanceKm = edits.distanceKm
  }
  if (edits.place !== undefined) next.place = edits.place || undefined
  if (edits.theme !== undefined) next.theme = edits.theme || undefined
  if (edits.deleted !== undefined) next.deleted = edits.deleted || undefined
  if (edits.race !== undefined) next.race = edits.race
  if (edits.event !== undefined) next.event = edits.event || undefined
  if (edits.raceDistanceKm !== undefined) next.raceDistanceKm = edits.raceDistanceKm ?? undefined
  if (edits.durationSec !== undefined) next.durationSec = edits.durationSec ?? undefined
  if (edits.memo !== undefined) next.memo = edits.memo || undefined
  if (edits.feeling !== undefined) next.feeling = edits.feeling ?? undefined
  if (next.durationSec && (edits.durationSec !== undefined || edits.distanceKm !== undefined || edits.raceDistanceKm !== undefined)) next.paceSecPerKm = Math.round(next.durationSec / (next.raceDistanceKm ?? next.distanceKm))
  else if (edits.durationSec === null) next.paceSecPerKm = undefined
  // otherwise keep a pace written in the log ("평페 434")
  return next
}

/** Corrects the race fields of the index-th activity of a day (or marks it as a race / not a race). */
export async function editRace(date: string, index: number, edits: RaceEdits) {
  await db.transaction('rw', db.days, async () => {
    const day = await db.days.get(date)
    if (!day?.activities[index]) return
    const activities = day.activities.map((a, i) => (i === index ? applyRaceEdits(a, edits) : a))
    await db.days.put({ ...day, activities, savedAt: Date.now() })
  })
}

export interface RunChanges {
  date: string
  distanceKm: number
  place?: string
  theme?: string
  durationSec?: number
  memo?: string
  feeling?: Feeling
  /** strength: the exercises done */
  exercises?: string[]
  /** ball sports and 기타: the sport's name */
  sport?: string
}

/**
 * Edits a run (or any other workout). Changing the date moves it: the run becomes an app-entered run on the new day,
 * and the original is marked deleted so a re-import of the log doesn't put it back.
 */
export async function editRun(date: string, index: number, c: RunChanges) {
  await db.transaction('rw', db.days, async () => {
    const day = await db.days.get(date)
    const run = day?.activities[index]
    if (!day || !run) return
    const edits: RaceEdits = {
      distanceKm: c.distanceKm,
      place: c.place ?? null,
      theme: c.theme ?? null,
      durationSec: c.durationSec ?? null,
      memo: c.memo?.trim() || null,
      feeling: c.feeling ?? null,
    }
    const extra = (a: Activity): Activity => ({
      ...a,
      ...(c.exercises !== undefined && { exercises: c.exercises.length ? c.exercises : undefined }),
      ...(c.sport !== undefined && { sport: c.sport || undefined }),
    })
    if (c.date === date) {
      const activities = day.activities.map((a, i) => (i === index ? extra(applyRaceEdits(a, edits)) : a))
      await db.days.put({ ...day, activities, savedAt: Date.now() })
      return
    }
    const moved = extra(applyRaceEdits({ ...run, source: 'app', appEdits: undefined }, edits))
    await db.days.put({ ...day, activities: removeRun(day.activities, index), savedAt: Date.now() })
    const target = (await db.days.get(c.date)) ?? emptyDay(c.date)
    await db.days.put({ ...target, activities: [...target.activities, moved], savedAt: Date.now() })
  })
}

/** Deletes a run: app-entered runs are removed, logged or watch runs are marked deleted. */
export async function deleteRun(date: string, index: number) {
  await db.transaction('rw', db.days, async () => {
    const day = await db.days.get(date)
    if (!day?.activities[index]) return
    await db.days.put({ ...day, activities: removeRun(day.activities, index), savedAt: Date.now() })
  })
}

function removeRun(activities: Activity[], index: number): Activity[] {
  return activities[index].source === 'app'
    ? activities.filter((_, i) => i !== index)
    : activities.map((a, i) => (i === index ? applyRaceEdits(a, { deleted: true }) : a))
}

/** Adds a race that is not in the log as a run of its own. */
export async function addRace(date: string, event: string, distanceKm: number, durationSec?: number) {
  await db.transaction('rw', db.days, async () => {
    const day = (await db.days.get(date)) ?? emptyDay(date)
    const base: Activity = { kind: 'run', distanceKm, source: 'app', companions: [], details: [], tags: [] }
    const run = applyRaceEdits(base, { race: true, event, durationSec: durationSec ?? null })
    await db.days.put({ ...day, activities: [...day.activities, run], savedAt: Date.now() })
  })
}

/** Merges a Garmin Connect export into the stored days. */
export async function saveGarmin(activities: GarminActivity[]): Promise<GarminMergeStats> {
  return db.transaction('rw', db.days, async () => {
    const dates = [...new Set(activities.map((a) => a.date))]
    const existing = (await db.days.bulkGet(dates)).filter((d) => !!d)
    const { days, stats } = mergeGarmin(existing, activities, emptyDay)
    const savedAt = Date.now()
    await db.days.bulkPut(days.map((d) => ({ ...d, savedAt })))
    return stats
  })
}

async function ensureShoes(names: (string | undefined)[]) {
  const unique = [...new Set(names.filter((n): n is string => !!n))]
  const existing = new Set((await db.shoes.bulkGet(unique)).filter((s) => !!s).map((s) => s.name))
  await db.shoes.bulkAdd(unique.filter((n) => !existing.has(n)).map((name) => newShoe(name)))
}

const newShoe = (name: string): Shoe => ({ name, initialKm: 0, retired: false, createdAt: Date.now() })

/** Adds a run entered in the app to the day (creating the day if needed). */
export interface NewRun {
  shoe?: string
  theme?: string
  place?: string
  memo?: string
  feeling?: Feeling
}

export async function addRun(date: string, distanceKm: number, r: NewRun = {}) {
  const { shoe, theme, feeling } = r
  await db.transaction('rw', db.days, db.shoes, async () => {
    const day = (await db.days.get(date)) ?? emptyDay(date)
    const run: Activity = {
      kind: 'run',
      distanceKm,
      shoe,
      theme,
      place: r.place?.trim() || undefined,
      memo: r.memo?.trim() || undefined,
      feeling,
      source: 'app',
      companions: [],
      details: [],
      tags: [],
    }
    await db.days.put({ ...day, activities: [...day.activities, run], savedAt: Date.now() })
    await ensureShoes([shoe])
  })
}

/** Adds a workout other than a run (walk, hike, strength, ball sport) entered in the app. */
export async function addWorkout(
  date: string,
  w: Pick<Activity, 'kind'> & Partial<Pick<Activity, 'distanceKm' | 'durationSec' | 'place' | 'sport' | 'exercises' | 'memo' | 'feeling'>>,
) {
  await db.transaction('rw', db.days, async () => {
    const day = (await db.days.get(date)) ?? emptyDay(date)
    const a: Activity = {
      kind: w.kind,
      distanceKm: w.distanceKm ?? 0,
      durationSec: w.durationSec || undefined,
      place: w.place?.trim() || undefined,
      sport: w.sport,
      exercises: w.exercises?.length ? w.exercises : undefined,
      memo: w.memo?.trim() || undefined,
      feeling: w.feeling,
      source: 'app',
      companions: [],
      details: [],
      tags: [],
    }
    await db.days.put({ ...day, activities: [...day.activities, a], savedAt: Date.now() })
  })
}

/** Sets the after-workout note of the index-th activity of a day; kept when the log is imported again. */
export async function setMemo(date: string, index: number, memo: string | undefined, feeling: Feeling | undefined) {
  await editRace(date, index, { memo: memo?.trim() || null, feeling: feeling ?? null })
}

/** Sets (or clears) the shoe of the index-th activity of a day. */
export async function setRunShoe(date: string, index: number, shoe: string | undefined) {
  await db.transaction('rw', db.days, db.shoes, async () => {
    const day = await db.days.get(date)
    if (!day?.activities[index]) return
    const activities = day.activities.map((a, i) => (i === index ? { ...a, shoe } : a))
    await db.days.put({ ...day, activities, savedAt: Date.now() })
    await ensureShoes([shoe])
  })
}

export async function updateShoe(name: string, change: Partial<Pick<Shoe, 'initialKm' | 'retired'>>) {
  const shoe = (await db.shoes.get(name)) ?? newShoe(name)
  await db.shoes.put({ ...shoe, ...change })
}

function emptyDay(date: string): StoredDay {
  return { date, activities: [], metrics: {}, stretching: false, rest: false, notes: [], issues: [], raw: [], savedAt: Date.now() }
}

export async function clearDays() {
  await db.days.clear()
}
