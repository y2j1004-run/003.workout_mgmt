// Jack Daniels' VDOT: a fitness number from a race result, used to predict other race times and
// to set training paces (Daniels' Running Formula; oxygen cost and time-to-exhaustion curves).

import { races, runsOf } from './stats'
import type { DayEntry } from '../import/parseLog'
import { addDays, fmtTime } from './stats'
import { durationOf } from './workouts'

/** ml/kg/min needed to run at v metres per minute */
const oxygenCost = (v: number) => -4.6 + 0.182258 * v + 0.000104 * v * v
/** share of VO2max that can be held for t minutes */
const sustainable = (t: number) => 0.8 + 0.1894393 * Math.exp(-0.012778 * t) + 0.2989558 * Math.exp(-0.1932605 * t)

export function vdotOf(km: number, sec: number): number {
  const t = sec / 60
  return oxygenCost((km * 1000) / t) / sustainable(t)
}

/** Seconds per km at a given share of VO2max. */
function paceAt(vdot: number, share: number): number {
  const target = vdot * share
  // solve 0.000104 v² + 0.182258 v − (4.6 + target) = 0
  const v = (-0.182258 + Math.sqrt(0.182258 ** 2 + 4 * 0.000104 * (4.6 + target))) / (2 * 0.000104)
  return 60000 / v
}

/** Predicted finish in seconds for a distance. */
export function predictSec(vdot: number, km: number): number {
  let lo = km * 120
  let hi = km * 900
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2
    if (vdotOf(km, mid) > vdot) lo = mid
    else hi = mid
  }
  return Math.round((lo + hi) / 2)
}

export interface TrainingPaces {
  /** slow and fast end, seconds per km */
  easy: [number, number]
  marathon: number
  threshold: number
  interval: number
  /** repetition (R) pace, for short fast repeats */
  repetition: number
}

export function trainingPaces(vdot: number): TrainingPaces {
  return {
    easy: [paceAt(vdot, 0.62), paceAt(vdot, 0.7)].map(Math.round) as [number, number],
    marathon: Math.round(predictSec(vdot, 42.195) / 42.195),
    threshold: Math.round(paceAt(vdot, 0.88)),
    interval: Math.round(paceAt(vdot, 0.975)),
    // Daniels' R pace runs about 6 s per 400 m faster than I pace
    repetition: Math.round(paceAt(vdot, 0.975)) - 15,
  }
}

export interface ReferenceRace {
  date: string
  name: string
  km: number
  sec: number
  vdot: number
}

/** The best timed race of the last six months (else the last year), 5km or longer. */
export function referenceRace(days: DayEntry[], today: string): ReferenceRace | undefined {
  const timed = races(days).flatMap((r) => {
    const km = r.raceDistanceKm ?? r.distanceKm
    const sec = r.durationSec ?? (r.paceSecPerKm ? r.paceSecPerKm * km : undefined)
    return km >= 5 && sec && r.date <= today ? [{ date: r.date, name: r.event ?? '대회', km, sec: Math.round(sec), vdot: vdotOf(km, sec) }] : []
  })
  for (const months of [6, 12]) {
    const from = addDays(today, -Math.round(months * 30.5))
    const best = timed.filter((r) => r.date >= from).sort((a, b) => b.vdot - a.vdot)[0]
    if (best) return best
  }
  return undefined
}

export const fmtPace = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`

export interface Fitness {
  vdot: number
  paces: TrainingPaces
  /** where the number comes from, for the user */
  basis: string
  /** true when guessed from training runs rather than taken from a race */
  estimated?: boolean
}

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`
const km1 = (n: number) => `${(Math.round(n * 10) / 10).toLocaleString('ko-KR')}km`

/** VDOT from the best race of the last 6–12 months, else a conservative guess from training runs. */
export function fitnessOf(days: DayEntry[], today: string): Fitness | undefined {
  const ref = referenceRace(days, today)
  if (ref) return { vdot: ref.vdot, paces: trainingPaces(ref.vdot), basis: `${md(ref.date)} ${ref.name} ${km1(ref.km)} ${fmtTime(ref.sec)} 기준` }
  const from = addDays(today, -90)
  const recent = runsOf(days).flatMap((r) => {
    const sec = durationOf(r)
    return r.date >= from && r.date <= today && r.distanceKm >= 5 && sec ? [{ r, v: vdotOf(r.distanceKm, sec) }] : []
  })
  if (!recent.length) return undefined
  const best = recent.sort((a, b) => b.v - a.v)[0]
  return {
    vdot: best.v,
    paces: trainingPaces(best.v),
    basis: `대회 기록이 없어 ${md(best.r.date)} 훈련(${km1(best.r.distanceKm)})으로 추정 — 실제보다 낮을 수 있어요`,
    estimated: true,
  }
}
