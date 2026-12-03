import { describe, expect, it } from 'vitest'
import type { Activity, DayEntry } from '../import/parseLog'
import { claudeUrl, coach, commandOf, dataSummary, fitnessOf, paceZone } from './coach'
import { addDays } from './stats'
import { trainingPaces } from './vdot'

const run = (km: number, sec: number, hr?: number, extra: Partial<Activity> = {}): Activity => ({
  kind: 'run',
  distanceKm: km,
  durationSec: sec,
  companions: [],
  details: [],
  tags: [],
  garmin: hr ? { startTime: 'x', distanceKm: km, durationSec: sec, avgHr: hr } : undefined,
  ...extra,
})
const day = (date: string, ...activities: Activity[]): DayEntry => ({ date, activities, metrics: {}, stretching: false, rest: false, notes: [], issues: [], raw: [] })

const TODAY = '2026-12-03' // Thursday
const maxHr = { bpm: 178, basis: 'test' }
// four weeks of easy 10km runs every other day at 5:40/km, HR 130 (zone 3)
const base: DayEntry[] = Array.from({ length: 14 }, (_, i) => day(addDays(TODAY, -28 + i * 2), run(10, 3400, 130)))
// a 10K race at 45:00 a month ago
const withRace = [day('2026-11-08', run(10, 2700, 168, { race: true, event: '10K 대회' })), ...base].sort((a, b) => a.date.localeCompare(b.date))

describe('running coach', () => {
  it('takes VDOT from a race, else a conservative guess from training', () => {
    const f = fitnessOf(withRace, TODAY)!
    expect(f.vdot).toBeCloseTo(45.4, 0)
    expect(f.basis).toContain('10K 대회')
    expect(fitnessOf(base, TODAY)!.basis).toContain('추정')
    expect(fitnessOf([], TODAY)).toBeUndefined()
  })

  it('names the Daniels zone of a pace', () => {
    const p = trainingPaces(45)
    expect(paceZone(p.easy[0], p)).toBe('이지(E)')
    expect(paceZone(p.marathon, p)).toBe('마라톤(M)')
    expect(paceZone(p.threshold, p)).toBe('역치(T)')
    expect(paceZone(p.interval, p)).toBe('인터벌(I) 이상')
    expect(paceZone(p.easy[0] + 60, p)).toBe('회복(R)')
  })

  it('reviews the last run and flags a high heart rate at an easy pace', () => {
    const days = [...withRace, day(TODAY, run(8, 8 * 360, 160))]
    const r = coach('daily', { days, today: TODAY, maxHr })
    expect(r.title).toBe('데일리 · 12/3')
    expect(r.lines[0]).toContain('8km')
    expect(r.lines[0]).toContain('5존')
    expect(r.tips.join(' ')).toContain('심박이 높아요')
  })

  it('sums the week and checks the 80/20 balance', () => {
    const days = [...base, day('2026-11-30', run(10, 2700, 165)), day('2026-12-02', run(10, 2700, 165))]
    const r = coach('weekly', { days, today: TODAY, maxHr, weeklyKmGoal: 40 })
    expect(r.title).toBe('주간 · 11/30~12/3')
    expect(r.lines.join('\n')).toContain('주간 목표 40km')
    expect(r.tips.join(' ')).toContain('80/20')
  })

  it('reads training load for the current state', () => {
    const heavy = [...base, ...[0, 1, 2, 3, 4, 5, 6].map((i) => day(addDays(TODAY, -i), run(15, 15 * 340, 135)))]
    expect(coach('status', { days: heavy, today: TODAY, maxHr }).tips[0]).toContain('🔴')
    expect(coach('status', { days: base, today: TODAY, maxHr }).tips[0]).toMatch(/🟢|🔵/)
  })

  it('prepares for the next race with a prediction and the taper', () => {
    const races = [{ id: 'r', date: '2026-12-13', name: '하프 대회', distanceKm: 21.0975, goalSec: 6000 }]
    const r = coach('race', { days: withRace, today: TODAY, maxHr, races })
    expect(r.lines[0]).toContain('D-10')
    expect(r.lines.join('\n')).toContain('필요 VDOT')
    expect(r.tips.join(' ')).toContain('테이퍼')
    expect(coach('race', { days: withRace, today: TODAY }).tips[0]).toContain('다가오는 대회')
  })

  it('lists records and predicted times', () => {
    const r = coach('tt', { days: withRace, today: TODAY })
    expect(r.lines[0]).toMatch(/^10K 최고 45:00/)
    expect(r.lines.join('\n')).toContain('하프')
  })

  it('suggests rest after a hard day and quality after easy days', () => {
    const hard = [...withRace, day(TODAY, run(12, 3000, 170))]
    expect(coach('tomorrow', { days: hard, today: TODAY, maxHr }).lines[0]).toContain('휴식')
    const easy = coach('tomorrow', { days: withRace, today: '2026-12-01', maxHr }) // Wednesday next
    expect(easy.lines[0]).toMatch(/역치|인터벌/)
    expect(coach('tomorrow', { days: [], today: TODAY }).lines.length).toBe(1)
  })

  it('understands typed questions', () => {
    expect(commandOf('내일 뭐 뛰지?')).toBe('tomorrow')
    expect(commandOf('이번 주 어때')).toBe('weekly')
    expect(commandOf('요즘 컨디션은?')).toBe('status')
    expect(commandOf('하프 대회 준비 잘 되고 있어?')).toBe('race')
    expect(commandOf('오늘 러닝 어땠어')).toBe('daily')
    expect(commandOf('신발 추천해줘')).toBeUndefined()
  })

  it('hands free questions to Claude with a short summary', () => {
    const s = dataSummary({ days: withRace, today: TODAY, maxHr })
    expect(s).toContain('VDOT')
    expect(s).toContain('최근 러닝:')
    const url = claudeUrl({ days: withRace, today: TODAY, maxHr }, '신발 추천해줘')
    expect(url.startsWith('https://claude.ai/new?q=')).toBe(true)
    expect(decodeURIComponent(url)).toContain('신발 추천해줘')
    expect(url.length).toBeLessThan(6000)
  })
})

describe('tomorrow agrees with the current state', () => {
  const night = (date: string, minutes: number) => ({ date, start: '', end: '', minutes, awake: 0, light: 0, deep: 0, rem: 0, source: 'test' })
  it('holds back the quality session when sleep is short, and asks for rest after a long streak', () => {
    const sleep = [0, 1, 2, 3, 4].map((i) => night(addDays('2026-12-01', -i), 330))
    expect(coach('tomorrow', { days: withRace, today: '2026-12-01', maxHr, sleep }).lines[0]).toContain('이지런')
    const streak = [...base, ...Array.from({ length: 12 }, (_, i) => day(addDays('2026-12-01', -i), run(6, 6 * 340, 130)))]
    expect(coach('tomorrow', { days: streak, today: '2026-12-01', maxHr }).lines[0]).toContain('완전 휴식')
  })
})
