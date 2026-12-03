import { describe, expect, it } from 'vitest'
import { localTime, parseTredictExport, TREDICT_FORMAT } from './tredict'

// made-up rows in the shape of Tredict's activity-list (extended summary) CSV
const CSV = `id,date,sportType,subSportType,title,notes,summary.durationTotal,summary.duration,summary.distance,summary.altitude.ascent,summary.calories,summary.heartrate,summary.heartrateMax,summary.cadence,timezone
a1,2026-12-02T21:30:58.155Z,running,generic,,,5005,5005,14712.78,9,798,132,158,186,Etc/GMT-9
a2,2026-12-01T22:19:01.035Z,misc,strength_training,"강도(가슴,등)",,819,819,,,40,83,106,,Etc/GMT-9
a3,2026-12-01T21:11:41.223Z,running,treadmill,러닝,트레드밀,3556,3487,9850.45,11,482,123,143,183,Etc/GMT-9
a4,2026-12-01T09:54:45.031Z,misc,walking,,,4118,3699,3015.49,64,181,100,120,110,Asia/Seoul
a5,2026-11-30T10:00:00.000Z,misc,yoga,,,1800,1800,,,90,80,95,,Asia/Seoul
`

const file = (extra: object = {}) => JSON.stringify({ format: TREDICT_FORMAT, exportedAt: '2026-12-03', activities: CSV, sleep: { '20261202': 22140, '20261201': 21780, bad: 1, '20261130': 0 }, ...extra })

describe('tredict export', () => {
  it('converts UTC to the watch local time', () => {
    expect(localTime('2026-12-02T21:30:58.155Z', 'Etc/GMT-9')).toBe('2026-12-03 06:30:58')
    expect(localTime('2026-12-01T09:54:45.031Z', 'Asia/Seoul')).toBe('2026-12-01 18:54:45')
    expect(localTime('2026-12-01T09:54:45.031Z', 'Not/AZone')).toBe('2026-12-01 18:54:45')
  })

  it('turns activities into Garmin-shaped rows on their local date', () => {
    const d = parseTredictExport(file())!
    expect(d.activities.map((a) => [a.date, a.type, a.kind])).toEqual([
      ['2026-11-30', 'Yoga', 'other'],
      ['2026-12-01', 'Walking', 'walk'],
      ['2026-12-02', 'Treadmill Running', 'run'],
      ['2026-12-02', 'Strength Training', 'strength'],
      ['2026-12-03', 'Running', 'run'],
    ])
    expect(d.activities.at(-1)).toEqual({
      date: '2026-12-03',
      startTime: '2026-12-03 06:30:58',
      type: 'Running',
      kind: 'run',
      title: undefined,
      distanceKm: 14.71,
      durationSec: 5005,
      avgHr: 132,
      maxHr: 158,
      cadence: 186,
      ascentM: 9,
      calories: 798,
    })
    const tread = d.activities.find((a) => a.type === 'Treadmill Running')!
    expect([tread.title, tread.distanceKm, tread.durationSec]).toEqual(['러닝', 9.85, 3487])
    expect(d.activities.find((a) => a.kind === 'strength')!.title).toBe('강도(가슴,등)')
    expect(d.activities.find((a) => a.kind === 'walk')!.cadence).toBeUndefined()
  })

  it('reads nightly sleep totals and skips empty or broken entries', () => {
    expect(parseTredictExport(file())!.sleep).toEqual([
      { date: '2026-12-01', start: '', end: '', minutes: 363, awake: 0, light: 0, deep: 0, rem: 0, source: 'Tredict' },
      { date: '2026-12-02', start: '', end: '', minutes: 369, awake: 0, light: 0, deep: 0, rem: 0, source: 'Tredict' },
    ])
  })

  it('rejects other files', () => {
    expect(parseTredictExport('not json')).toBeUndefined()
    expect(parseTredictExport(JSON.stringify({ format: 'other' }))).toBeUndefined()
    expect(parseTredictExport(file({ activities: undefined, sleep: undefined }))).toEqual({ exportedAt: '2026-12-03', activities: [], sleep: [] })
  })
})

describe('same watch activity from two exports', () => {
  it('matches start times written differently', async () => {
    const { sameStart } = await import('./mergeGarmin')
    expect(sameStart('2026-11-30 06:14:20', '2026-11-30 06:14:20')).toBe(true)
    expect(sameStart('2026-11-30 6:14', '2026-11-30 06:14:20')).toBe(true)
    expect(sameStart('2026/11/30 06:15:00', '2026-11-30 06:14:20')).toBe(true)
    expect(sameStart('2026-11-30 07:14:20', '2026-11-30 06:14:20')).toBe(false)
    expect(sameStart('', '2026-11-30 06:14:20')).toBe(false)
  })
})
