// The running coach tab: answers to fixed questions (데일리, 주간, 월간, 현재상태, 대회준비, TT, 내일훈련)
// worked out on the phone from the stored runs, using Jack Daniels' VDOT paces and the Garmin HR zones.
// No AI and nothing sent anywhere; free questions can be handed to Claude with a short summary.

import type { DayEntry } from '../import/parseLog'
import type { InBodyRecord } from '../inbody/inbody'
import type { SleepNight } from '../shealth/shealth'
import { avgSleep, fmtHours } from '../shealth/sleepStats'
import type { UpcomingRace } from '../db/upcoming'
import { intensityOf, zoneBounds, zoneOf, type MaxHr } from './fitness'
import { weekStart } from './home'
import { planNextWeek } from './plan'
import { addDays, fmtTime, isRace, personalBests, races, round1, runsOf, RACE_DISTANCES, type DatedActivity } from './stats'
import { fmtPace, predictSec, referenceRace, trainingPaces, vdotOf, type TrainingPaces } from './vdot'
import { durationOf } from './workouts'

export type CoachCommand = 'daily' | 'weekly' | 'monthly' | 'status' | 'race' | 'tt' | 'tomorrow'

export const COMMANDS: { id: CoachCommand; label: string; icon: string }[] = [
  { id: 'daily', label: '데일리', icon: '📝' },
  { id: 'weekly', label: '주간', icon: '📅' },
  { id: 'monthly', label: '월간', icon: '🗓️' },
  { id: 'status', label: '현재상태', icon: '🔋' },
  { id: 'race', label: '대회준비', icon: '🏁' },
  { id: 'tt', label: 'TT', icon: '⏱️' },
  { id: 'tomorrow', label: '내일훈련', icon: '👟' },
]

export interface CoachInput {
  days: DayEntry[]
  today: string
  maxHr?: MaxHr
  races?: UpcomingRace[]
  sleep?: SleepNight[]
  inbody?: InBodyRecord[]
  weeklyKmGoal?: number
}

export interface CoachReply {
  title: string
  lines: string[]
  tips: string[]
}

interface Run extends DatedActivity {
  sec?: number
  pace?: number
}

const km1 = (n: number) => `${round1(n).toLocaleString('ko-KR')}km`
const pct = (n: number) => `${Math.round(n * 100)}%`
const sum = (rs: Run[]) => rs.reduce((s, r) => s + r.distanceKm, 0)
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`
const DOW = ['일', '월', '화', '수', '목', '금', '토']
const dowOf = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay()

function allRuns(days: DayEntry[], today: string): Run[] {
  return runsOf(days)
    .filter((r) => r.date <= today && r.distanceKm > 0)
    .map((r) => {
      const sec = durationOf(r)
      return { ...r, sec, pace: sec ? sec / r.distanceKm : undefined }
    })
}

const inRange = (rs: Run[], from: string, to: string) => rs.filter((r) => r.date >= from && r.date <= to)

export interface Fitness {
  vdot: number
  paces: TrainingPaces
  /** where the number comes from, for the user */
  basis: string
}

/** VDOT from the best race of the last 6–12 months, else a conservative guess from training runs. */
export function fitnessOf(days: DayEntry[], today: string): Fitness | undefined {
  const ref = referenceRace(days, today)
  if (ref) return { vdot: ref.vdot, paces: trainingPaces(ref.vdot), basis: `${md(ref.date)} ${ref.name} ${km1(ref.km)} ${fmtTime(ref.sec)} 기준` }
  const recent = inRange(allRuns(days, today), addDays(today, -90), today).filter((r) => r.distanceKm >= 5 && r.sec)
  if (!recent.length) return undefined
  const best = recent.map((r) => ({ r, v: vdotOf(r.distanceKm, r.sec!) })).sort((a, b) => b.v - a.v)[0]
  return { vdot: best.v, paces: trainingPaces(best.v), basis: `대회 기록이 없어 ${md(best.r.date)} 훈련(${km1(best.r.distanceKm)})으로 추정 — 실제보다 낮을 수 있어요` }
}

/** Daniels zone a steady pace falls in. */
export function paceZone(pace: number, p: TrainingPaces): string {
  if (pace > p.easy[0] + 20) return '회복(R)'
  if (pace >= p.easy[1] - 5) return '이지(E)'
  if (pace > p.marathon - 5) return '마라톤(M)'
  if (pace > p.threshold - 5) return '역치(T)'
  return '인터벌(I) 이상'
}

const pacesLine = (f: Fitness) =>
  `VDOT ${f.vdot.toFixed(1)} → E ${fmtPace(f.paces.easy[1])}~${fmtPace(f.paces.easy[0])} · M ${fmtPace(f.paces.marathon)} · T ${fmtPace(f.paces.threshold)} · I ${fmtPace(f.paces.interval)} /km`

const hrCap = (max: MaxHr | undefined, zone: number) => (max ? zoneBounds(max)[zone] : undefined)

function runLine(r: Run, input: CoachInput, f?: Fitness): string {
  const parts = [km1(r.distanceKm)]
  if (r.sec) parts.push(fmtTime(r.sec))
  if (r.pace) parts.push(`${fmtPace(r.pace)}/km`)
  const hr = r.garmin?.avgHr
  const z = zoneOf(r, input.maxHr)
  if (hr) parts.push(`심박 ${hr}${z ? `(${z}존)` : ''}`)
  if (r.pace && f) parts.push(paceZone(r.pace, f.paces))
  const name = r.event ?? r.theme ?? r.place
  return `${md(r.date)}(${DOW[dowOf(r.date)]}) ${name ? `${name} · ` : ''}${parts.join(' · ')}`
}

function load(rs: Run[], today: string) {
  const acute = sum(inRange(rs, addDays(today, -6), today))
  const chronic = sum(inRange(rs, addDays(today, -27), today)) / 4
  return { acute, chronic, ratio: chronic ? acute / chronic : undefined }
}

const hardish = (r: Run, input: CoachInput) => {
  const i = intensityOf(r, input.maxHr)
  return isRace(r) || i === 'hard' || i === 'tempo' || r.distanceKm >= 18 || r.feeling === 'hard'
}

function daily(input: CoachInput): CoachReply {
  const rs = allRuns(input.days, input.today)
  const last = rs.at(-1)
  if (!last) return { title: '데일리', lines: ['아직 러닝 기록이 없어요. 기록이 들어오면 분석해 드릴게요.'], tips: [] }
  const f = fitnessOf(input.days, input.today)
  const day = rs.filter((r) => r.date === last.date)
  const lines = day.map((r) => runLine(r, input, f))
  const tips: string[] = []
  for (const r of day) {
    const i = intensityOf(r, input.maxHr)
    const zone = r.pace && f ? paceZone(r.pace, f.paces) : undefined
    if (i === 'easy' && zone?.startsWith('이지')) tips.push('심박·페이스 모두 이지 구간이에요. 유산소 기반을 쌓는 좋은 훈련이에요.')
    else if (i && i !== 'easy' && (zone?.startsWith('이지') || zone?.startsWith('회복')))
      tips.push('페이스는 이지인데 심박이 높아요. 피로, 수면 부족, 더위나 탈수 신호일 수 있어요. 다음 훈련은 가볍게 하세요.')
    else if (i === 'easy' && zone && !zone.startsWith('이지') && !zone.startsWith('회복')) tips.push('빠른 페이스를 낮은 심박으로 소화했어요. 컨디션이 좋거나 VDOT이 올랐다는 신호예요.')
    else if (i === 'hard' || isRace(r)) tips.push('고강도 훈련이었어요. 다음 1~2일은 이지런이나 휴식으로 회복하세요.')
    if (r.garmin?.cadence) {
      const c = r.garmin.cadence
      if (c < 170) tips.push(`케이던스 ${c}spm은 조금 낮아요. 보폭을 줄이고 발을 몸 아래에 딛으면 부상 위험이 줄어요.`)
    }
    if (r.memo) lines.push(`📝 ${r.memo}`)
  }
  if (last.date < addDays(input.today, -2)) tips.push(`마지막 러닝이 ${md(last.date)}이에요. 쉬는 기간이 길면 첫 러닝은 짧고 편하게 시작하세요.`)
  return { title: `데일리 · ${md(last.date)}`, lines, tips: [...new Set(tips)] }
}

function weekly(input: CoachInput): CoachReply {
  const rs = allRuns(input.days, input.today)
  const start = weekStart(input.today)
  const week = inRange(rs, start, input.today)
  const elapsed = Math.round((Date.parse(input.today) - Date.parse(start)) / 864e5)
  const lastWeekSame = sum(inRange(rs, addDays(start, -7), addDays(input.today, -7)))
  const avg4 = sum(inRange(rs, addDays(start, -28), addDays(start, -1))) / 4
  const total = sum(week)
  const longest = week.reduce<Run | undefined>((a, r) => (!a || r.distanceKm > a.distanceKm ? r : a), undefined)
  const lines = [
    `거리 ${km1(total)} · ${week.length}회 · 러닝 ${new Set(week.map((r) => r.date)).size}일`,
    `지난주 같은 요일까지 ${km1(lastWeekSame)} · 최근 4주 평균 주 ${km1(avg4)}`,
  ]
  if (input.weeklyKmGoal) lines.push(`주간 목표 ${km1(input.weeklyKmGoal)} 중 ${pct(total / input.weeklyKmGoal)}`)
  if (longest) lines.push(`가장 긴 러닝 ${runLine(longest, input)}`)
  const mix = { easy: 0, tempo: 0, hard: 0, none: 0 }
  for (const r of week) mix[intensityOf(r, input.maxHr) ?? 'none'] += r.distanceKm
  const withHr = mix.easy + mix.tempo + mix.hard
  if (withHr) lines.push(`강도(심박) 쉬움 ${pct(mix.easy / withHr)} · 템포 ${pct(mix.tempo / withHr)} · 고강도 ${pct(mix.hard / withHr)}`)
  const tips: string[] = []
  if (withHr && mix.easy / withHr < 0.75) tips.push('쉬운 강도가 75%보다 적어요. 80/20 원칙대로 대부분은 대화 가능한 페이스로 달리세요.')
  if (withHr && mix.easy / withHr >= 0.75 && mix.tempo + mix.hard === 0 && week.length >= 3) tips.push('이번 주는 모두 쉬운 강도예요. 컨디션이 좋으면 역치(T)나 인터벌 1회를 넣어도 좋아요.')
  if (longest && total > 20 && longest.distanceKm / total > 0.4) tips.push('장거리 한 번이 주간 거리의 40%를 넘어요. 평일 거리를 조금 늘리면 부담이 고르게 나뉘어요.')
  const projected = elapsed < 6 && total > 0 ? (total / (elapsed + 1)) * 7 : total
  if (avg4 && projected > avg4 * 1.3) tips.push(`이 속도면 주간 거리가 4주 평균보다 30% 넘게 늘어요(${km1(projected)} 예상). 갑작스러운 증가는 부상 위험이 커요.`)
  if (!week.length) tips.push('이번 주는 아직 러닝이 없어요. 가볍게 30분 이지런부터 시작하세요.')
  return { title: `주간 · ${md(start)}~${md(input.today)}`, lines, tips }
}

function monthly(input: CoachInput): CoachReply {
  const rs = allRuns(input.days, input.today)
  const start = weekStart(input.today)
  const lines: string[] = []
  const weeks: number[] = []
  for (let w = 4; w >= 0; w--) {
    const s = addDays(start, -7 * w)
    const e = w === 0 ? input.today : addDays(s, 6)
    const k = sum(inRange(rs, s, e))
    weeks.push(k)
    lines.push(`${md(s)} 주 ${w === 0 ? '(진행 중) ' : ''}${km1(k)}`)
  }
  const last30 = inRange(rs, addDays(input.today, -29), input.today)
  lines.push(`최근 30일 ${km1(sum(last30))} · ${last30.length}회 · 18km 이상 ${last30.filter((r) => r.distanceKm >= 18).length}회 · 강한 훈련 ${last30.filter((r) => hardish(r, input) && r.distanceKm < 18).length}회`)
  const tips: string[] = []
  // aerobic efficiency: easy runs, pace per heartbeat, first vs second half of the month
  const easy = last30.filter((r) => r.pace && r.garmin?.avgHr && intensityOf(r, input.maxHr) === 'easy')
  const mid = addDays(input.today, -15)
  const eff = (xs: Run[]) => (xs.length >= 2 ? xs.reduce((s, r) => s + 1000 / r.pace! / r.garmin!.avgHr!, 0) / xs.length : undefined)
  const [a, b] = [eff(easy.filter((r) => r.date < mid)), eff(easy.filter((r) => r.date >= mid))]
  if (a && b) {
    const change = (b - a) / a
    lines.push(`이지런 효율(같은 심박에서의 속도) ${change >= 0 ? '+' : ''}${(change * 100).toFixed(1)}% (전반 → 후반 15일)`)
    if (change > 0.02) tips.push('같은 심박에서 더 빨라졌어요. 유산소 능력이 좋아지고 있어요. 👍')
    if (change < -0.03) tips.push('같은 심박에서 느려졌어요. 피로가 쌓였거나 날씨·수면 영향일 수 있어요. 회복 주간을 고려해 보세요.')
  }
  const full = weeks.slice(0, 4)
  if (full.every((k, i) => i === 0 || k >= full[i - 1]) && full[3] > full[0] * 1.2) tips.push('4주 연속 거리가 늘었어요. 3~4주마다 한 주는 20~30% 줄여 회복하면 다음 상승이 더 안전해요.')
  if (full.some((k) => k === 0)) tips.push('러닝이 없는 주가 있었어요. 꾸준함이 가장 큰 실력 향상 요인이에요.')
  return { title: '월간 · 최근 5주', lines, tips }
}

function status(input: CoachInput): CoachReply {
  const rs = allRuns(input.days, input.today)
  const f = fitnessOf(input.days, input.today)
  const l = load(rs, input.today)
  const lines: string[] = []
  if (f) lines.push(pacesLine(f), `(${f.basis})`)
  lines.push(`최근 7일 ${km1(l.acute)} · 4주 평균 주 ${km1(l.chronic)}${l.ratio ? ` · 부하 비율 ${l.ratio.toFixed(2)}` : ''}`)
  let streak = 0
  while (rs.some((r) => r.date === addDays(input.today, -streak))) streak++
  if (streak >= 2) lines.push(`${streak}일 연속 러닝 중`)
  const sleep = input.sleep ? avgSleep(input.sleep, input.today, 7, 3) : undefined
  if (sleep) lines.push(`최근 7일 평균 수면 ${fmtHours(sleep)}`)
  const hardFeel = inRange(rs, addDays(input.today, -6), input.today).filter((r) => r.feeling === 'hard').length
  if (hardFeel) lines.push(`최근 7일 "힘들었음" ${hardFeel}회`)
  const tips: string[] = []
  let verdict = '🟢 좋음 — 계획대로 훈련해도 돼요.'
  if (l.ratio != null && l.ratio > 1.5) verdict = '🔴 과부하 — 최근 1주가 평소보다 50% 넘게 많아요. 2~3일은 쉬거나 아주 가볍게 달리세요.'
  else if ((l.ratio != null && l.ratio > 1.3) || hardFeel >= 2 || (sleep != null && sleep < 360)) verdict = '🟡 주의 — 피로 신호가 있어요. 강한 훈련은 하루 미루고 이지런으로 조절하세요.'
  else if (l.ratio != null && l.ratio < 0.7 && l.chronic > 0) verdict = '🔵 회복/감량 — 평소보다 적게 달리는 중이에요. 테이퍼나 회복 주간이라면 좋고, 아니라면 조금씩 늘려 보세요.'
  tips.push(verdict)
  if (sleep != null && sleep < 390) tips.push('수면이 6시간 30분보다 짧아요. 회복과 적응은 잘 때 일어나요. 30분만 더 자도 효과가 커요.')
  if (streak >= 7) tips.push('일주일 넘게 매일 달렸어요. 주 1회 완전 휴식이나 아주 짧은 회복런을 넣어 주세요.')
  if (!f) tips.push('대회나 TT 기록을 넣으면 VDOT으로 훈련 페이스를 정확히 알려드릴 수 있어요.')
  return { title: '현재상태', lines, tips }
}

const TAPER_DAYS = (km: number) => (km >= 40 ? 21 : km >= 20 ? 14 : 7)
const LONG_NEEDED = (km: number) => (km >= 40 ? 30 : km >= 20 ? 18 : km >= 10 ? 14 : 10)

function race(input: CoachInput): CoachReply {
  const next = (input.races ?? []).filter((r) => r.date >= input.today).sort((a, b) => a.date.localeCompare(b.date))[0]
  if (!next) return { title: '대회준비', lines: ['예정된 대회가 없어요.'], tips: ['설정 → 다가오는 대회에 대회 날짜와 거리(목표 기록)를 넣으면 준비 상태와 페이스 전략을 알려드릴게요.'] }
  const rs = allRuns(input.days, input.today)
  const left = Math.round((Date.parse(next.date) - Date.parse(input.today)) / 864e5)
  const f = fitnessOf(input.days, input.today)
  const lines = [`${next.name} · ${md(next.date)} · ${km1(next.distanceKm)} · D-${left}`]
  const tips: string[] = []
  if (f) {
    const pred = predictSec(f.vdot, next.distanceKm)
    lines.push(`현재 VDOT ${f.vdot.toFixed(1)} 예상 기록 ${fmtTime(pred)} (${fmtPace(pred / next.distanceKm)}/km)`)
    if (next.goalSec) {
      const goalVdot = vdotOf(next.distanceKm, next.goalSec)
      lines.push(`목표 ${fmtTime(next.goalSec)} (${fmtPace(next.goalSec / next.distanceKm)}/km) → 필요 VDOT ${goalVdot.toFixed(1)}`)
      const gap = goalVdot - f.vdot
      if (gap > 1.5) tips.push(`목표가 현재 실력보다 VDOT ${gap.toFixed(1)} 높아요. 초반을 목표보다 5~10초/km 느리게 시작하고 후반에 올리는 전략이 안전해요.`)
      else if (gap > 0) tips.push('목표가 현재 실력과 비슷해요. 목표 페이스를 균일하게 지키면 충분히 가능해요.')
      else tips.push('현재 실력으로 목표보다 빠르게 달릴 수 있어요. 컨디션이 좋으면 목표를 조금 올려도 돼요.')
    }
  }
  const longest6w = inRange(rs, addDays(input.today, -42), input.today).reduce((m, r) => Math.max(m, r.distanceKm), 0)
  lines.push(`최근 6주 최장 거리 ${km1(longest6w)} (권장 ${LONG_NEEDED(next.distanceKm)}km 이상)`)
  const taper = TAPER_DAYS(next.distanceKm)
  if (left <= 1) tips.push('대회 직전이에요. 오늘은 휴식이나 15~20분 조깅 + 짧은 가속주 3~4개, 탄수화물 위주 식사, 일찍 주무세요.')
  else if (left <= taper) tips.push(`테이퍼 기간이에요(대회 ${taper}일 전부터). 거리는 줄이고 강도는 짧게 유지하세요. 새로운 시도는 하지 마세요.`)
  else if (left <= 56) tips.push('대회 특화 기간이에요. 주 1회 대회 페이스 구간 훈련과 장거리를 꾸준히 넣으세요.')
  else tips.push('아직 기초를 쌓을 시간이 충분해요. 거리를 천천히 늘리고 역치(T) 훈련으로 지구력을 키우세요.')
  if (longest6w < LONG_NEEDED(next.distanceKm) && left > taper) tips.push(`장거리가 부족해요. 테이퍼 전까지 ${LONG_NEEDED(next.distanceKm)}km 장거리를 1~2회 해 두세요.`)
  if (f && next.distanceKm >= 20) tips.push(`대회 페이스 참고: M ${fmtPace(f.paces.marathon)}/km. 10km마다 물·젤을 챙기세요.`)
  return { title: '대회준비', lines, tips }
}

function tt(input: CoachInput): CoachReply {
  const f = fitnessOf(input.days, input.today)
  const lines: string[] = []
  const pbs = personalBests(races(input.days))
  for (const { label, race: r } of pbs) {
    const k = r.raceDistanceKm ?? r.distanceKm
    lines.push(`${label} 최고 ${fmtTime(r.durationSec!)} (${md(r.date)}${r.event ? ` ${r.event}` : ''}) → VDOT ${vdotOf(k, r.durationSec!).toFixed(1)}`)
  }
  if (f) {
    lines.push(`현재 기준(${f.basis})`)
    lines.push(RACE_DISTANCES.map((d) => `${d.label} ${fmtTime(predictSec(f.vdot, d.km))}`).join(' · '))
  }
  const tips = [
    f
      ? `5K TT를 하면 실력을 다시 잴 수 있어요. 목표 ${fmtTime(predictSec(f.vdot, 5))}(${fmtPace(predictSec(f.vdot, 5) / 5)}/km) 근처로 시작해 마지막 1km에 올리세요.`
      : '5K TT로 실력을 재 보세요. 15분 워밍업 → 5km 최선 → 10분 쿨다운. 결과를 대회 기록으로 넣으면 VDOT이 계산돼요.',
    'TT 기록은 운동 → 러닝 기록하기에서 대회로 표시하면 VDOT과 훈련 페이스에 반영돼요.',
  ]
  if (!lines.length) lines.push('아직 시간이 기록된 대회나 TT가 없어요.')
  return { title: 'TT · 기록과 예상', lines, tips }
}

function tomorrow(input: CoachInput): CoachReply {
  const rs = allRuns(input.days, input.today)
  const day = addDays(input.today, 1)
  const f = fitnessOf(input.days, input.today)
  const lines: string[] = []
  const tips: string[] = []
  const cap2 = hrCap(input.maxHr, 2)
  const easyPace = f ? `${fmtPace(f.paces.easy[1])}~${fmtPace(f.paces.easy[0])}/km` : '대화가 가능한 편한 페이스'
  // Monday: use next week's plan
  if (dowOf(day) === 1) {
    const plan = planNextWeek({ days: input.days, inbody: input.inbody ?? [], today: input.today, weeklyKmGoal: input.weeklyKmGoal, maxHr: input.maxHr, races: input.races, sleep: input.sleep })
    const p = plan?.days.find((d) => d.date === day)
    if (p?.items.length) {
      for (const it of p.items) lines.push(`${it.title}${it.km ? ` ${km1(it.km)}` : ''}${it.detail ? ` — ${it.detail}` : ''}`)
      tips.push('홈의 "다음 주 추천" 계획 첫날이에요.')
      return { title: `내일훈련 · ${md(day)}(${DOW[dowOf(day)]})`, lines, tips }
    }
  }
  const nextRace = (input.races ?? []).find((r) => r.date === day)
  if (nextRace) return { title: `내일훈련 · ${md(day)}`, lines: [`🏁 ${nextRace.name} 대회날이에요!`], tips: ['오늘은 쉬고, 내일 워밍업 10~15분 후 출발하세요. 초반 오버페이스만 조심하세요.'] }
  const l = load(rs, input.today)
  const last2 = inRange(rs, addDays(input.today, -1), input.today)
  const lastQuality = [...rs].reverse().find((r) => hardish(r, input) && r.distanceKm < 18)
  const lastLong = [...rs].reverse().find((r) => r.distanceKm >= 16)
  const daysSince = (r?: Run) => (r ? Math.round((Date.parse(input.today) - Date.parse(r.date)) / 864e5) : 99)
  const recentEasy = inRange(rs, addDays(input.today, -27), input.today).filter((r) => !hardish(r, input)).map((r) => r.distanceKm).sort((a, b) => a - b)
  const easyKm = Math.max(5, Math.round(recentEasy[Math.floor(recentEasy.length / 2)] ?? 6))
  const weekend = dowOf(day) === 0 || dowOf(day) === 6
  // the same warning signs as 현재상태, so the two answers agree
  const sleep = input.sleep ? avgSleep(input.sleep, input.today, 7, 3) : undefined
  const hardFeel = inRange(rs, addDays(input.today, -6), input.today).filter((r) => r.feeling === 'hard').length
  let streak = 0
  while (rs.some((r) => r.date === addDays(input.today, -streak))) streak++
  const tired = (sleep != null && sleep < 360) || hardFeel >= 2 || (l.ratio ?? 1) > 1.3
  if (streak >= 10 && !weekend) {
    lines.push(`😴 완전 휴식 (또는 20~30분 아주 가벼운 회복런${cap2 ? `, 심박 ${cap2} 이하` : ''})`)
    tips.push(`${streak}일 연속 달렸어요. 하루 쉬어야 몸이 훈련에 적응하고 부상 위험이 줄어요.`)
  } else if (last2.some((r) => hardish(r, input)) || (l.ratio ?? 1) > 1.4) {
    lines.push(`😴 휴식 또는 회복런 30~40분 (${f ? `${fmtPace(f.paces.easy[0] + 15)}/km보다 느리게` : '아주 편하게'}${cap2 ? `, 심박 ${cap2} 이하` : ''})`)
    tips.push(last2.some((r) => hardish(r, input)) ? '최근 이틀 안에 강한 훈련이 있었어요. 회복해야 다음 훈련 효과가 커요.' : '최근 1주 부하가 평소보다 많아요.')
  } else if (weekend && daysSince(lastLong) >= 6) {
    const longKm = Math.min(32, Math.max(12, Math.round(l.chronic * 0.3)))
    lines.push(`🏃 장거리 ${longKm}km · ${easyPace}${cap2 ? ` · 심박 ${hrCap(input.maxHr, 3)} 이하` : ''}`)
    tips.push('주말 장거리로 지구력을 쌓아요. 처음 2/3는 편하게, 마지막에만 조금 올려도 좋아요.')
  } else if (!weekend && daysSince(lastQuality) >= 4 && tired) {
    lines.push(`🙂 이지런 ${Math.max(5, easyKm - 2)}km · ${easyPace}${cap2 ? ` · 심박 ${hrCap(input.maxHr, 3)} 이하` : ''}`)
    tips.push(`강한 훈련을 할 때지만 ${sleep != null && sleep < 360 ? '수면이 부족해요' : '피로 신호가 있어요'}. 컨디션이 돌아오면 역치·인터벌을 하세요.`)
  } else if (!weekend && daysSince(lastQuality) >= 4) {
    const threshold = !lastQuality || /인터벌|interval/i.test(`${lastQuality.theme ?? ''}${lastQuality.event ?? ''}`)
    if (f && threshold) lines.push(`⚡ 역치 훈련: 워밍업 2km → T페이스 ${fmtPace(f.paces.threshold)}/km로 20분(또는 5분×4, 휴식 1분) → 쿨다운 2km`)
    else if (f) lines.push(`⚡ 인터벌: 워밍업 2km → 1km×5 @ ${fmtPace(f.paces.interval)}/km (휴식 3분 조깅) → 쿨다운 2km`)
    else lines.push('⚡ 템포런: 워밍업 2km → 약간 숨찬 페이스 20분 → 쿨다운 2km')
    tips.push(`마지막 강한 훈련이 ${daysSince(lastQuality) >= 99 ? '없어요' : `${daysSince(lastQuality)}일 전이에요`}. 주 1~2회 질 높은 훈련이 실력을 올려요.`)
  } else {
    lines.push(`🙂 이지런 ${easyKm}km · ${easyPace}${cap2 ? ` · 심박 ${hrCap(input.maxHr, 3)} 이하` : ''}`)
    tips.push('편하게 달리며 다음 강한 훈련을 위해 회복하는 날이에요. 끝에 100m 가속주 4~6개를 넣으면 좋아요.')
  }
  return { title: `내일훈련 · ${md(day)}(${DOW[dowOf(day)]})`, lines, tips }
}

export function coach(cmd: CoachCommand, input: CoachInput): CoachReply {
  return { daily, weekly, monthly, status, race, tt, tomorrow }[cmd](input)
}

const KEYWORDS: [CoachCommand, RegExp][] = [
  ['tomorrow', /내일|다음 ?훈련|뭐 ?(뛰|달리)|훈련 ?추천|추천 ?훈련/],
  ['race', /대회|레이스|마라톤 ?준비|하프 ?준비|테이퍼/],
  ['tt', /tt|타임 ?트라이얼|기록|vdot|예상|pb|최고/i],
  ['status', /상태|컨디션|피로|부하|회복/],
  ['monthly', /월간|한 ?달|이번 ?달|30일/],
  ['weekly', /주간|이번 ?주|일주일/],
  ['daily', /데일리|오늘|어제|최근 ?러닝|방금/],
]

/** Which question a typed message asks, if it matches one. */
export function commandOf(text: string): CoachCommand | undefined {
  return KEYWORDS.find(([, re]) => re.test(text))?.[0]
}

/** A short text of the runner's data for asking Claude a free question. */
export function dataSummary(input: CoachInput): string {
  const rs = allRuns(input.days, input.today)
  const f = fitnessOf(input.days, input.today)
  const l = load(rs, input.today)
  const out = [`[내 러닝 데이터 · ${input.today}]`]
  if (f) out.push(`${pacesLine(f)} (${f.basis})`)
  if (input.maxHr) out.push(`최대심박 ${input.maxHr.bpm}`)
  const start = weekStart(input.today)
  out.push(`주간 거리(최근 5주): ${[4, 3, 2, 1, 0].map((w) => km1(sum(inRange(rs, addDays(start, -7 * w), w ? addDays(start, -7 * w + 6) : input.today)))).join(', ')}`)
  out.push(`최근 7일 ${km1(l.acute)}, 4주 평균 주 ${km1(l.chronic)}`)
  const sleep = input.sleep ? avgSleep(input.sleep, input.today, 7, 3) : undefined
  if (sleep) out.push(`7일 평균 수면 ${fmtHours(sleep)}`)
  const next = (input.races ?? []).filter((r) => r.date >= input.today).sort((a, b) => a.date.localeCompare(b.date))[0]
  if (next) out.push(`다음 대회: ${next.name} ${next.date} ${km1(next.distanceKm)}${next.goalSec ? ` 목표 ${fmtTime(next.goalSec)}` : ''}`)
  out.push('최근 러닝:')
  for (const r of rs.slice(-8)) out.push(`- ${runLine(r, input, f)}`)
  return out.join('\n')
}

/** Opens Claude with the data and the question filled in. */
export function claudeUrl(input: CoachInput, question: string): string {
  const q = `${dataSummary(input)}\n\n위 데이터를 보고 잭 다니엘스 VDOT 기준으로 러닝 코치처럼 답해줘.\n질문: ${question || '지금 내 훈련 상태를 분석하고 조언해줘.'}`
  return `https://claude.ai/new?q=${encodeURIComponent(q)}`
}
