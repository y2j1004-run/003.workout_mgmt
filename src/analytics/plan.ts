// Suggests next week's training from the last few weeks: how much and on which days the user runs,
// recent races and how runs felt, the weekly distance goal, and the latest InBody segments.
// Plain rules, no external service, following Jack Daniels: build volume by at most ~10% a week,
// back off after races, hard weeks, rising load, slower easy runs or short sleep; with a race ahead,
// pick the sessions by Daniels' phase (기초 → 초기 품질 → 전환 품질 → 최종 품질·테이퍼), add the
// marathon checkpoints when a goal time is set, the rest easy, plus strength work.

import type { DayEntry } from '../import/parseLog'
import type { InBodyRecord } from '../inbody/inbody'
import { weekStart } from './home'
import { intensityMix, intensityOf, trainingHr, type MaxHr } from './fitness'
import { addDays, fmtTime, isRace, races, runsOf, type DatedActivity } from './stats'
import { fitnessOf, fmtPace, predictSec, referenceRace, vdotOf } from './vdot'
import { themeOf } from './themes'
import { didStrength, durationOf } from './workouts'
import type { UpcomingRace } from '../db/upcoming'
import type { SleepNight } from '../shealth/shealth'
import { avgSleep, fmtHours } from '../shealth/sleepStats'

export type PlanKind = 'race' | 'long' | 'quality' | 'easy' | 'strength' | 'rest'

export interface PlanItem {
  kind: PlanKind
  title: string
  km?: number
  detail?: string
}

export interface PlanDay {
  date: string
  /** 월 … 일 */
  dow: string
  items: PlanItem[]
}

export interface WeekPlan {
  start: string
  targetKm: number
  /** why the plan looks the way it does */
  reasons: string[]
  days: PlanDay[]
  /** the next race the plan works toward */
  race?: UpcomingRace
}

export interface PlanInput {
  days: DayEntry[]
  inbody: InBodyRecord[]
  today: string
  weeklyKmGoal?: number
  maxHr?: MaxHr
  /** races the user has signed up for */
  races?: UpcomingRace[]
  /** nights imported from Samsung Health */
  sleep?: SleepNight[]
}

const DOW = ['월', '화', '수', '목', '금', '토', '일']
const dowOf = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7
const half = (n: number) => Math.round(n * 2) / 2
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0

/** Daniels' four training phases, counted back from the race. */
export type Phase = 1 | 2 | 3 | 4

export function phaseOf(weeksOut: number): Phase | undefined {
  if (weeksOut > 24) return undefined
  return weeksOut <= 5 ? 4 : weeksOut <= 11 ? 3 : weeksOut <= 17 ? 2 : 1
}

const PHASE: Record<Phase, string> = {
  1: '1단계 기초 — 이지런과 롱런으로 거리를 쌓고 짧은 가속주만 넣어요',
  2: '2단계 초기 품질 — 빠른 반복(R)으로 스피드와 자세를, 크루즈 인터벌(T)로 역치를 다져요',
  3: '3단계 전환 품질 — 인터벌(I)로 최대산소섭취량을 키우는 가장 힘든 시기예요',
  4: '4단계 최종 품질 — 역치(T)와 대회 페이스 위주로 대회를 준비해요',
}

type Session = 'T' | 'T-long' | 'I' | 'R'

/** Change in pace per heartbeat on easy runs, last two weeks vs the two before (negative: slower at the same HR). */
function easyEfficiencyChange(runs: DatedActivity[], maxHr: MaxHr | undefined, today: string): number | undefined {
  if (!maxHr) return undefined
  const eff = (from: number, to: number) => {
    const xs = runs.flatMap((r) => {
      const sec = durationOf(r)
      const hr = r.garmin?.avgHr
      return r.date > addDays(today, -to) && r.date <= addDays(today, -from) && sec && hr && r.distanceKm >= 3 && intensityOf(r, maxHr) === 'easy' ? [(r.distanceKm * 1000) / sec / hr] : []
    })
    return xs.length >= 2 ? xs.reduce((s, x) => s + x, 0) / xs.length : undefined
  }
  const [before, now] = [eff(14, 28), eff(0, 14)]
  return before && now ? (now - before) / before : undefined
}

/** Plans the week starting the Monday after `today`; undefined when there is too little history. */
export function planNextWeek({ days, inbody, today, weeklyKmGoal, maxHr, races = [], sleep = [] }: PlanInput): WeekPlan | undefined {
  const runs = runsOf(days)
  const start = addDays(weekStart(today), 7)
  // the four whole weeks before the current one, newest first
  const weeks = [1, 2, 3, 4].map((w) => {
    const from = addDays(weekStart(today), -7 * w)
    const to = addDays(from, 6)
    const r = runs.filter((x) => x.date >= from && x.date <= to)
    return {
      from,
      km: r.reduce((s, x) => s + x.distanceKm, 0),
      runDays: new Set(r.map((x) => x.date)).size,
      longest: Math.max(0, ...r.map((x) => x.distanceKm)),
      strength: days.filter((d) => d.date >= from && d.date <= to && didStrength(d)).length,
    }
  })
  const avgKm = weeks.reduce((s, w) => s + w.km, 0) / 4
  if (avgKm < 3) return undefined
  const lastKm = weeks[0].km
  const reasons: string[] = [`최근 4주 평균 ${Math.round(avgKm)}km/주, 지난주 ${Math.round(lastKm)}km`]

  // how hard the last stretch was
  // a race in the eight days before the planned week calls for an easier week
  const race = runs.filter((r) => r.date > addDays(start, -9) && r.date <= today && isRace(r)).at(-1)
  const hardFeels = runs.filter((r) => r.date > addDays(today, -7) && r.date <= today && r.feeling === 'hard').length
  const climbing = weeks[0].km > weeks[1].km && weeks[1].km > weeks[2].km && weeks[2].km > weeks[3].km
  const kmIn = (n: number) => runs.filter((r) => r.date > addDays(today, -n) && r.date <= today).reduce((s, r) => s + r.distanceKm, 0)
  const loadRatio = kmIn(28) ? kmIn(7) / (kmIn(28) / 4) : undefined
  let streak = 0
  while (runs.some((r) => r.date === addDays(today, -streak))) streak++

  // build about 10% a week: over the four-week average, or over last week once it is near the average
  let cap = lastKm >= avgKm * 0.8 ? Math.max(avgKm * 1.1, Math.min(lastKm * 1.1, avgKm * 1.15)) : avgKm * 1.1
  let target = Math.min(cap, Math.max(lastKm * 1.3, avgKm * 0.6))
  let recovery = false
  if (race) {
    target = avgKm * 0.7
    recovery = true
    reasons.push(`${race.date.slice(5).replace('-', '.')} 대회 후라 회복 주간으로 거리를 30% 줄였어요`)
  } else if (hardFeels >= 2) {
    target = avgKm * 0.85
    recovery = true
    reasons.push(`최근 7일에 '힘들었어요'가 ${hardFeels}번이라 거리를 15% 줄였어요`)
  } else if (climbing) {
    target = avgKm * 0.8
    recovery = true
    reasons.push('3주 연속 거리가 늘어서 한 주 쉬어 가는 주로 잡았어요')
  } else if (loadRatio != null && loadRatio > 1.3) {
    target = cap = Math.min(target, avgKm)
    reasons.push(`최근 7일 거리가 4주 평균의 ${loadRatio.toFixed(1)}배라 부상 위험을 줄이려고 평균 수준으로 유지해요`)
  } else if (lastKm > avgKm * 1.2) {
    target = cap = avgKm
    reasons.push('지난주가 평소보다 많아서 평균 수준으로 유지해요')
  } else if (lastKm * 1.3 < cap) {
    reasons.push('지난주가 평소보다 적어서 지난주의 30% 이내로만 늘렸어요')
  } else {
    reasons.push('컨디션이 괜찮아 거리를 최대 10%만 늘렸어요 (주 10% 넘게 늘리면 부상 위험이 커져요)')
  }
  if (weeklyKmGoal && !recovery) {
    const clamped = Math.min(Math.max(weeklyKmGoal, avgKm * 0.7), cap)
    if (Math.abs(clamped - target) >= 1 || weeklyKmGoal > clamped + 1)
      reasons.push(weeklyKmGoal > clamped ? `주간 목표 ${weeklyKmGoal}km까지는 한 주에 10%씩만 늘려 가요` : `주간 목표 ${weeklyKmGoal}km에 맞춰 조정했어요`)
    target = clamped
  }
  // signs of fatigue: hold back volume and keep only one hard session
  let tired = false
  const effChange = easyEfficiencyChange(runs, maxHr, today)
  if (effChange != null && effChange < -0.03 && !recovery) {
    target *= 0.9
    tired = true
    reasons.push(`같은 심박에서 이지런 속도가 ${Math.round(-effChange * 100)}% 느려졌어요(최근 2주). 피로 신호라 거리를 10% 줄이고 강도 훈련은 한 번만 넣어요`)
  }
  // short sleep lately: hold back a little (not on top of a recovery week)
  const sleepMin = avgSleep(sleep, today)
  if (sleepMin != null && sleepMin < 390 && !recovery) {
    target *= 0.9
    if (sleepMin < 360) tired = true
    reasons.push(`최근 7일 평균 수면이 ${fmtHours(sleepMin)}으로 짧아 거리를 10% 줄였어요${sleepMin < 360 ? '. 강도 훈련도 한 번만 넣어요' : ''}. 잠을 먼저 챙기세요`)
  } else if (sleepMin != null && sleepMin >= 420) {
    reasons.push(`최근 7일 평균 수면 ${fmtHours(sleepMin)}으로 회복은 충분해요`)
  }
  // taper toward a race: in its week, and the week (two for a marathon) before
  const nextRace = races.filter((r) => r.date >= start).sort((a, b) => a.date.localeCompare(b.date))[0]
  const weeksOut = nextRace ? Math.floor((Date.parse(nextRace.date) - Date.parse(start)) / (7 * 864e5)) : undefined
  const size = nextRace ? (nextRace.distanceKm >= 30 ? 'full' : nextRace.distanceKm >= 15 ? 'half' : 'short') : undefined
  const marathon = size === 'full'
  const TAPER: Record<string, number[]> = { full: [0.5, 0.75, 0.9], half: [0.6, 0.85], short: [0.75] }
  const taper = size && weeksOut != null ? TAPER[size][weeksOut] : undefined
  const phase = nextRace && weeksOut != null && !taper ? phaseOf(weeksOut) : undefined
  if (phase) reasons.push(`🏁 ${nextRace!.name}(${raceLabel(nextRace!.distanceKm)})까지 D-${daysBetween(today, nextRace!.date)} · 다니엘스 ${PHASE[phase]}`)
  if (taper) {
    target = avgKm * taper
    recovery = false
    // the volume reasons above no longer apply
    reasons.splice(1)
    reasons.push(`🏁 ${nextRace!.name}(${raceLabel(nextRace!.distanceKm)})까지 D-${daysBetween(today, nextRace!.date)}`)
    const pct = Math.round(taper * 100)
    reasons.push(
      weeksOut === 0
        ? `대회 주간이라 대회 말고는 평소의 ${pct}%만 달려요`
        : weeksOut === 1
          ? `대회 전 주라 거리를 평소의 ${pct}%로 줄이고 롱런도 짧게 해요`
          : `대회 2주 전이라 거리를 평소의 ${pct}%로 줄이기 시작해요`,
    )
  }
  target = Math.max(5, Math.round(target))

  const hr = trainingHr(maxHr)
  const easyHr = hr ? ` · ${hr.easy}` : ''
  // paces from the best recent race result, else a guess from training
  const ref = referenceRace(days, today)
  const fit = fitnessOf(days, today)
  const paces = fit?.paces
  const easyPace = paces ? ` · ${fmtPace(paces.easy[1])}~${perKm(paces.easy[0])}` : ''
  if (ref) reasons.splice(1, 0, `기준 기록: ${ref.date.slice(2).replaceAll('-', '.')} ${ref.name} ${raceLabel(ref.km)} ${fmtTime(ref.sec)} (VDOT ${ref.vdot.toFixed(1)})`)
  else if (fit) reasons.splice(1, 0, `[추정] VDOT ${fit.vdot.toFixed(1)} — ${fit.basis}`)
  if (maxHr?.lthr) reasons.push(`심박 구간은 젖산역치 심박 ${maxHr.lthr} 기준(Friel)이에요. 손목 심박은 빠른 훈련에서 오차가 커서 인터벌은 페이스로 판단하세요`)
  let racePace: number | undefined
  if (nextRace && weeksOut != null && weeksOut <= 3) {
    const predicted = ref ? predictSec(ref.vdot, nextRace.distanceKm) : undefined
    racePace = (nextRace.goalSec ?? predicted ?? 0) / nextRace.distanceKm || undefined
    if (predicted) {
      const gap = nextRace.goalSec ? (predicted - nextRace.goalSec) / predicted : 0
      const verdict = !nextRace.goalSec
        ? ''
        : gap > 0.03
          ? ` — 목표 ${fmtTime(nextRace.goalSec)}은 도전적이에요`
          : gap < -0.03
            ? ` — 목표 ${fmtTime(nextRace.goalSec)}은 여유 있어요`
            : ` — 목표 ${fmtTime(nextRace.goalSec)}과 비슷해요`
      reasons.push(`기준 기록으로 본 ${nextRace.name} 예상 기록 ${fmtTime(predicted)}${verdict}`)
    }
  }
  // the goal against current fitness, and a fallback pace for a marathon goal that is still far off
  const goalPace = nextRace?.goalSec ? nextRace.goalSec / nextRace.distanceKm : undefined
  const goalVdot = nextRace?.goalSec ? vdotOf(nextRace.distanceKm, nextRace.goalSec) : undefined
  if (phase && goalVdot && fit) {
    const gap = goalVdot - fit.vdot
    reasons.push(
      `목표 ${fmtTime(nextRace!.goalSec!)}의 필요 VDOT ${goalVdot.toFixed(1)} · 지금 ${fit.vdot.toFixed(1)}${fit.estimated ? ' [추정]' : ''} → ${gap > 0.2 ? `${gap.toFixed(1)} 더 올려야 해요` : '지금 체력으로 가능한 목표예요'}`,
    )
    if (marathon && gap > 1.5 && goalPace)
      reasons.push(`B 플랜: 점검 기준을 통과하지 못하면 대회 페이스를 ${fmtPace(goalPace + 5)}~${perKm(goalPace + 8)} (${fmtTime((goalPace + 5) * 42.195)}~${fmtTime((goalPace + 8) * 42.195)})로 낮춰요`)
  }
  if (marathon && fit && !fit.estimated) {
    // a full marathon well below the fitness shorter races show: endurance is the limiter
    const fullVdot = Math.max(0, ...racesOf(days).flatMap((r) => (r.km >= 40 && r.date >= addDays(today, -365) && r.date <= today ? [r.vdot] : [])))
    if (fullVdot && fit.vdot - fullVdot >= 3) reasons.push(`풀코스 기록의 VDOT(${fullVdot.toFixed(1)})가 짧은 대회보다 ${(fit.vdot - fullVdot).toFixed(1)} 낮아요. 속도보다 롱런·대회 페이스 지구력과 초반 페이스 조절이 핵심이에요`)
  }
  if (nextRace && weeksOut === 0) return raceWeek({ start, race: nextRace, target, reasons, easyHr: easyPace + easyHr, racePace, inbody })

  // which weekdays: the user's usual running days, keeping at least one day off
  const since = addDays(weekStart(today), -56)
  const usual = DOW.map((_, i) => new Set(runs.filter((r) => r.date >= since && dowOf(r.date) === i).map((r) => r.date)).size)
  let runDays = Math.min(6, Math.max(3, median(weeks.map((w) => w.runDays)) || 3))
  if (recovery) runDays = Math.max(3, runDays - 1)
  const runDow = [...DOW.keys()].sort((a, b) => usual[b] - usual[a] || a - b).slice(0, runDays).sort((a, b) => a - b)

  // the long run goes on the weekend day that usually holds the longest run
  const longScore = (i: number) => median(runs.filter((r) => r.date >= since && dowOf(r.date) === i).map((r) => r.distanceKm))
  const longDow = [5, 6].filter((i) => runDow.includes(i)).sort((a, b) => longScore(b) - longScore(a))[0] ?? runDow.at(-1)!

  // the long run: about 30% of the week and 150 minutes, longer in a marathon's last phases
  const recentLong = median(weeks.map((w) => w.longest).filter((x) => x > 0))
  const latePhase = marathon && phase != null && phase >= 3
  const minutesCap = (150 * 60) / (paces ? (paces.easy[0] + paces.easy[1]) / 2 : 330)
  const longCap = taper ? recentLong * (weeksOut === 1 ? 0.65 : 0.85) : latePhase ? 35 : Math.min(35, minutesCap)
  let longKm = half(Math.min(recovery ? recentLong * 0.6 : Math.max(recentLong, target * 0.25) * 1.05, target * (latePhase ? 0.35 : 0.3), longCap))
  const longPace = `${paces ? ` · ${perKm(paces.easy[0])} 안팎` : ''}${easyHr}`
  let long: PlanItem = { kind: 'long', title: recovery ? '롱런 (가볍게)' : 'LSD 롱런', km: longKm, detail: `편한 속도로 끝까지${longPace}` }
  // the long run is a hard day of its own when it holds race-pace work or a checkpoint
  let hardLong = false
  if (marathon && goalPace && !recovery && !taper && weeksOut != null) {
    const cp = weeksOut >= 8 && weeksOut <= 10 ? { km: 30, m: 10 } : weeksOut >= 4 && weeksOut <= 6 ? { km: target >= 95 ? 35 : 32, m: target >= 95 ? 20 : 16 } : undefined
    if (cp && recentLong >= cp.km * 0.85 && target * 0.4 >= cp.km * 0.9) {
      longKm = cp.km
      hardLong = true
      long = { kind: 'long', title: '📍 체크포인트 롱런', km: cp.km, detail: `${cp.km - cp.m}km 편하게 → 마지막 ${cp.m}km 목표 페이스 ${perKm(goalPace)}${hr ? ` · ${hr.marathon}` : ''} · 심박이 크게 오르지 않고 유지되면 통과` }
      reasons.push(`📍 점검 주간: ${cp.km}km 롱런 중 ${cp.m}km를 목표 페이스로 버티는지 확인해요`)
    } else if (cp) {
      reasons.push(`📍 지금은 ${cp.km}km(목표 페이스 ${cp.m}km) 점검 롱런 시기인데 최근 롱런이 ${Math.round(recentLong)}km라 이번 주는 ${longKm}km로 늘려 가요`)
    } else if (weeksOut === 3 && goalVdot) {
      // about one VDOT above the marathon goal: the half a goal-ready runner should manage
      const tt = predictSec(goalVdot + 1, 21.0975)
      hardLong = true
      longKm = 25
      long = { kind: 'long', title: '📍 하프 TT (점검)', km: 25, detail: `워밍업 2km → 하프 ${fmtTime(tt)} 이하 (${perKm(tt / 21.0975)}) → 쿨다운 2km · 통과하면 목표 페이스 유지, 못 하면 B 플랜` }
      reasons.push(`📍 대회 3주 전 점검: 하프 ${fmtTime(tt)} 이하면 목표 페이스를 그대로 가요`)
    } else if (latePhase && !(tired && phase === 3)) {
      const mKm = phase === 3 ? Math.min(10, Math.max(6, Math.round(longKm * 0.3))) : Math.min(16, Math.max(10, Math.round(longKm * 0.5)), Math.max(0, longKm - 6))
      if (mKm >= 6) {
        hardLong = true
        long = { kind: 'long', title: '대회 페이스 롱런 (M)', km: longKm, detail: `${half(longKm - mKm)}km 편하게 → ${phase === 3 ? '마지막 ' : ''}${mKm}km 목표 페이스 ${perKm(goalPace)}${hr ? ` · ${hr.marathon}` : ''}` }
      }
    }
  }

  // hard midweek sessions: by phase, fewer when tired, none in a recovery week
  const lastQuality = runs.filter((r) => r.date > addDays(today, -14) && ['인터벌', '템포', '지속주', '빌드업'].includes(themeOf(r).theme ?? '')).at(-1)
  const menu: Session[] = taper
    ? ['T']
    : !phase
      ? [!lastQuality || themeOf(lastQuality).theme !== '인터벌' ? 'I' : 'T']
      : phase === 1
        ? []
        : phase === 2
          ? ['R', 'T']
          : phase === 3
            ? ['I', 'T']
            : marathon
              ? ['T-long']
              : ['T-long', 'I']
  let count = recovery || runDays < 3 ? 0 : taper || !phase ? 1 : tired || runDays < 5 ? 1 : 2
  if (hardLong) count = tired ? 0 : Math.min(count, 1)
  count = Math.min(count, menu.length)
  const q1 = count ? [longDow - 3, longDow - 2, longDow - 4].find((i) => i >= 0 && runDow.includes(i)) : undefined
  const q2 = count >= 2 && q1 != null ? [q1 - 2, q1 - 3].find((i) => i >= (longDow === 6 ? 1 : 0) && runDow.includes(i)) : undefined
  const wu = target >= 50 ? 3 : 2
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
  const session = (s: Session): PlanItem => {
    if (taper && nextRace) {
      const km = half(Math.max(6, target * 0.15))
      return { kind: 'quality', title: '레이스 페이스런', km, detail: `워밍업 2km → 대회 페이스 ${half(Math.min(km * 0.5, nextRace.distanceKm * 0.25))}km → 쿨다운${racePace ? ` · ${perKm(racePace)}` : ''}` }
    }
    if (s === 'R') {
      const reps = clamp(Math.round((target * 0.05) / 0.4), 6, 12)
      return { kind: 'quality', title: '빠른 반복 (R)', km: half(wu + reps * 0.8 + 2), detail: `워밍업 ${wu}km → 400m × ${reps}회(400m 천천히 조깅) → 쿨다운 2km${paces ? ` · 400m ${fmtPace(paces.repetition * 0.4)} (${perKm(paces.repetition)})` : ''} · 짧고 빠르게, 자세에 집중` }
    }
    if (s === 'I') {
      const reps = clamp(Math.round(target * 0.08), 4, 8)
      return { kind: 'quality', title: '인터벌 (I)', km: half(wu + reps * 1.4 + 2), detail: `워밍업 ${wu}km → 1km × ${reps}회(400m 조깅) → 쿨다운 2km${paces ? ` · 1km ${perKm(paces.interval)}` : ''}${hr ? ` · ${hr.interval}` : ''}` }
    }
    if (s === 'T-long') {
      const reps = target >= 70 ? 3 : 2
      return { kind: 'quality', title: '역치런 (T)', km: half(wu + reps * 3.4 + 2), detail: `워밍업 ${wu}km → 3km × ${reps}회(2분 조깅) → 쿨다운 2km${paces ? ` · T ${perKm(paces.threshold)}` : ''}${hr ? ` · ${hr.threshold}` : ''}` }
    }
    const reps = clamp(Math.round((target * 0.1) / 1.6), 3, 6)
    return { kind: 'quality', title: '크루즈 인터벌 (T)', km: half(wu + reps * 1.8 + 2), detail: `워밍업 ${wu}km → 1.6km × ${reps}회(1분 조깅) → 쿨다운 2km${paces ? ` · T ${perKm(paces.threshold)}` : ''}${hr ? ` · ${hr.threshold}` : ''}` }
  }
  const quality = new Map<number, PlanItem>()
  if (q1 != null && q2 != null) {
    quality.set(q2, session(menu[0]))
    quality.set(q1, session(menu[1]))
  } else if (q1 != null) quality.set(q1, session(menu[0]))

  const qualityKm = [...quality.values()].reduce((s, x) => s + (x.km ?? 0), 0)
  const easyDays = runDow.filter((i) => i !== longDow && !quality.has(i))
  const easyKm = easyDays.length ? half(Math.max(4, (target - longKm - qualityKm) / easyDays.length)) : 0
  // phase 1 (and recovery weeks before a race) keep leg speed with short strides on two easy runs
  const strides = new Set(phase === 1 && !recovery ? easyDays.filter((i) => i !== longDow + 1 && i !== 0).slice(0, 2) : [])

  const plan: PlanDay[] = DOW.map((dow, i) => ({ date: addDays(start, i), dow, items: [] }))
  for (const i of runDow) {
    if (i === longDow) plan[i].items.push(long)
    else if (quality.has(i)) plan[i].items.push(quality.get(i)!)
    else if (strides.has(i)) plan[i].items.push({ kind: 'easy', title: '이지런 + 가속주', km: easyKm, detail: `편하게 달린 뒤 100m 가속주 6회(걷기로 회복)${easyPace}${easyHr}` })
    else plan[i].items.push({ kind: 'easy', title: i === longDow + 1 || i === 0 ? '회복 조깅' : '이지런', km: easyKm, detail: `대화할 수 있는 속도${easyPace}${easyHr}` })
  }

  // a long streak of running days: keep one day completely free, strength included
  const restDow = streak >= 10 ? [...DOW.keys()].find((i) => !runDow.includes(i)) : undefined
  if (restDow != null) reasons.push(`${streak}일 연속 달렸어요. ${DOW[restDow]}요일은 웨이트도 쉬는 완전 휴식일이에요`)

  // strength: as often as lately (at least twice), not the day before the long run or a quality day
  const strengthCount = Math.min(3, Math.max(2, median(weeks.map((w) => w.strength))))
  const avoid = new Set([longDow, longDow - 1, restDow ?? -1, ...[...quality.keys()].map((i) => i - 1)])
  const slots = [...DOW.keys()].filter((i) => !avoid.has(i)).sort((a, b) => Number(runDow.includes(a)) - Number(runDow.includes(b)) || a - b)
  const picked: number[] = []
  for (const i of slots) if (picked.length < strengthCount && picked.every((p) => Math.abs(p - i) > 1)) picked.push(i)
  const sessions = strengthSessions(inbody, reasons)
  picked.sort((a, b) => a - b).forEach((i, n) => plan[i].items.push(sessions[n % sessions.length]))

  for (const d of plan) if (!d.items.length) d.items.push({ kind: 'rest', title: '휴식', detail: '푹 쉬거나 가벼운 걷기·스트레칭' })

  if (maxHr) {
    const mix = intensityMix(days, maxHr, addDays(today, -27), today)
    if (mix.easyShare != null && mix.easyShare < 0.75) reasons.push(`최근 쉬운 러닝 비율이 ${Math.round(mix.easyShare * 100)}%라 이지런은 심박을 꼭 낮게 유지하세요 (80/20)`)
  }
  return { start, targetKm: weekKm(plan), reasons, days: plan, race: nextRace && weeksOut != null && weeksOut <= 3 ? nextRace : undefined }
}

/** Timed races with their VDOT. */
function racesOf(days: DayEntry[]) {
  return races(days).flatMap((r) => {
    const km = r.raceDistanceKm ?? r.distanceKm
    const sec = r.durationSec ?? (r.paceSecPerKm ? r.paceSecPerKm * km : undefined)
    return km >= 5 && sec ? [{ date: r.date, km, vdot: vdotOf(km, sec) }] : []
  })
}

const weekKm = (plan: PlanDay[]) => Math.round(plan.reduce((s, d) => s + d.items.reduce((t, x) => t + (x.kind === 'race' ? 0 : (x.km ?? 0)), 0), 0))
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5)
const perKm = (sec: number) => `${fmtPace(sec)}/km`
function raceLabel(km: number) {
  if (Math.abs(km - 42.195) < 0.5) return '풀코스'
  if (Math.abs(km - 21.0975) < 0.3) return '하프'
  return `${Math.round(km * 10) / 10}km`
}

/**
 * The week with the race in it: sharpen early, rest or shake out the day before, the race,
 * then recovery. No long run; at most one light strength session well before the race.
 */
function raceWeek(o: {
  start: string
  race: UpcomingRace
  target: number
  reasons: string[]
  /** pace and heart rate hint for easy runs */
  easyHr: string
  /** goal pace, or the predicted one */
  racePace?: number
  inbody: InBodyRecord[]
}): WeekPlan {
  const { start, race, target, reasons, easyHr, racePace } = o
  const raceDow = dowOf(race.date)
  const plan: PlanDay[] = DOW.map((dow, i) => ({ date: addDays(start, i), dow, items: [] }))
  const pace = race.goalSec
    ? `목표 ${fmtTime(race.goalSec)} (페이스 ${perKm(race.goalSec / race.distanceKm)})`
    : racePace
      ? `예상 ${fmtTime(racePace * race.distanceKm)} (페이스 ${perKm(racePace)}) · 초반에 무리하지 않기`
      : '초반에 무리하지 말고 후반에 힘 쓰기'
  plan[raceDow].items.push({ kind: 'race', title: `🏁 ${race.name}`, km: Math.round(race.distanceKm * 10) / 10, detail: pace })
  if (raceDow >= 1) plan[raceDow - 1].items.push({ kind: 'easy', title: '가볍게 몸풀기', km: 3, detail: '20분 조깅 + 짧은 가속주 3회, 일찍 자기' })
  // before the race: one sharpening run 3–5 days out, easy runs otherwise, a day off two days out
  const before = [...Array(Math.max(0, raceDow - 1)).keys()]
  const sharpen = before.filter((i) => raceDow - i >= 3 && raceDow - i <= 5).at(-1)
  const easyBefore = before.filter((i) => i !== sharpen && raceDow - i !== 2)
  const sharpenKm = sharpen == null ? 0 : half(Math.min(10, Math.max(6, target * 0.25)))
  const easyKm = easyBefore.length ? half(Math.min(10, Math.max(4, (target - sharpenKm - 3) / easyBefore.length))) : 0
  if (sharpen != null) {
    const reps = race.distanceKm >= 15 ? `대회 페이스 ${race.distanceKm >= 30 ? 5 : 3}km` : '1km × 3회 대회 페이스'
    const goalPace = racePace ? ` · ${perKm(racePace)}` : ''
    plan[sharpen].items.push({ kind: 'quality', title: '레이스 페이스 점검', km: sharpenKm, detail: `워밍업 2km → ${reps} → 쿨다운${goalPace}` })
  }
  for (const i of easyBefore) plan[i].items.push({ kind: 'easy', title: '이지런', km: easyKm, detail: `짧고 편하게${easyHr}` })
  // after the race: a day off, then short recovery jogs
  for (let i = raceDow + 2; i < 7; i++) plan[i].items.push({ kind: 'easy', title: '회복 조깅', km: half(Math.min(easyKm || 5, race.distanceKm * 0.3)), detail: '아주 천천히, 다리가 무거우면 걷기로' })
  const strengthDay = before.find((i) => raceDow - i >= 4)
  if (strengthDay != null) plan[strengthDay].items.push({ ...strengthSessions(o.inbody, [])[0], title: '웨이트 (가볍게)', detail: '평소 무게의 70%, 세트 수 줄이기' })
  for (const d of plan) if (!d.items.length) d.items.push({ kind: 'rest', title: '휴식', detail: '푹 쉬기' })
  reasons.push('대회 전날은 가볍게, 대회 다음 날은 쉬어요')
  return { start, targetKm: weekKm(plan), reasons, days: plan, race }
}

/** Two strength sessions, shaped by the latest InBody segment results. */
function strengthSessions(inbody: InBodyRecord[], reasons: string[]): PlanItem[] {
  const seg = [...inbody].sort((a, b) => a.date.localeCompare(b.date)).reverse().find((r) => r.segments)?.segments
  const armPct = seg?.rightArm?.pct != null && seg.leftArm?.pct != null ? Math.min(seg.rightArm.pct, seg.leftArm.pct) : undefined
  const upper: PlanItem = { kind: 'strength', title: '웨이트 · 상체', detail: '체스트프레스, 숄더프레스, 랫풀다운, 시티드 케이블 로우, 턱걸이' }
  const lower: PlanItem = { kind: 'strength', title: '웨이트 · 하체·코어', detail: '스쿼트, 루마니안 데드리프트, 런지, 레그컬 (롱런 전날은 피하기)' }
  if (seg?.rightArm && seg.leftArm) {
    const weak = seg.rightArm.kg < seg.leftArm.kg ? '오른' : '왼'
    const diff = (Math.abs(seg.rightArm.kg - seg.leftArm.kg) / Math.max(seg.rightArm.kg, seg.leftArm.kg)) * 100
    if (diff >= 2) upper.detail += ` · ${weak}팔 한쪽 운동 1세트 추가`
  }
  if (armPct != null && armPct < 100) {
    reasons.push(`인바디 팔 근육이 표준(100%)보다 낮은 쪽이 있어(${armPct}%) 상체 웨이트를 먼저 넣었어요`)
    return [upper, lower, upper]
  }
  return [lower, upper, lower]
}
