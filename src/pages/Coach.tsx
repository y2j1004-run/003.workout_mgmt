import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useRef, useState } from 'react'
import { claudeUrl, coach, commandOf, COMMANDS, type CoachCommand, type CoachInput, type CoachReply } from '../analytics/coach'
import { ageOn, maxHeartRate } from '../analytics/fitness'
import { runsOf } from '../analytics/stats'
import { db } from '../db/db'
import { getGoals } from '../db/goals'
import { getProfile } from '../db/profile'
import { getUpcomingRaces } from '../db/upcoming'

const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)

type Message = { from: 'me'; text: string } | { from: 'coach'; reply: CoachReply; ask?: string }

const HELLO: CoachReply = {
  title: '러닝 코치예요 🏃',
  lines: ['아래 버튼을 누르거나 "이번 주 어때?", "내일 뭐 뛰지?"처럼 물어보세요. 내 기록을 잭 다니엘스 VDOT과 심박존 기준으로 분석해 드려요.'],
  tips: ['모든 분석은 휴대폰 안에서 계산돼요. 그 밖의 자유 질문은 "Claude에게 물어보기"로 내 기록 요약과 함께 Claude 앱에 넘겨 드려요.'],
}

/** The running coach tab: a chat that answers fixed questions from the stored runs. */
export default function Coach() {
  const days = useLiveQuery(() => db.days.orderBy('date').toArray())
  const inbody = useLiveQuery(() => db.inbody.orderBy('date').toArray())
  const sleep = useLiveQuery(() => db.sleep.orderBy('date').toArray())
  const profile = useLiveQuery(getProfile)
  const races = useLiveQuery(getUpcomingRaces)
  const goals = useLiveQuery(getGoals)
  const [messages, setMessages] = useState<Message[]>([{ from: 'coach', reply: HELLO }])
  const [text, setText] = useState('')
  const end = useRef<HTMLDivElement>(null)

  // braces: newer browsers return a promise from scrollIntoView, which React would take for a cleanup
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages])

  if (!days || !inbody || !sleep || !profile || !races || !goals) return null
  const now = today()
  const input: CoachInput = {
    days,
    today: now,
    inbody,
    sleep,
    races,
    weeklyKmGoal: goals.weeklyKm,
    maxHr: maxHeartRate(runsOf(days), ageOn(profile.birthYear, now), profile.maxHr, profile.lthr),
  }

  const ask = (cmd: CoachCommand, said?: string) => {
    const label = COMMANDS.find((c) => c.id === cmd)!.label
    setMessages((m) => [...m, { from: 'me', text: said ?? label }, { from: 'coach', reply: coach(cmd, input) }])
  }

  const send = () => {
    const t = text.trim()
    if (!t) return
    setText('')
    const cmd = commandOf(t)
    if (cmd) return ask(cmd, t)
    setMessages((m) => [
      ...m,
      { from: 'me', text: t },
      {
        from: 'coach',
        reply: {
          title: '이 질문은 Claude에게 물어볼게요',
          lines: ['앱 안의 코치는 데일리·주간·월간·현재상태·대회준비·TT·내일훈련을 답할 수 있어요.', '아래 버튼을 누르면 내 기록 요약과 질문을 담아 Claude 앱이 열려요.'],
          tips: [],
        },
        ask: t,
      },
    ])
  }

  return (
    <div className="flex min-h-full flex-col">
      <h1 className="mb-3 text-2xl font-bold">러닝 코치</h1>
      <div className="flex-1 space-y-3 pb-2" aria-live="polite">
        {messages.map((m, i) =>
          m.from === 'me' ? (
            <div key={i} className="flex justify-end">
              <p className="max-w-[80%] rounded-2xl rounded-br-sm bg-teal-700 px-3 py-2 text-sm text-white">{m.text}</p>
            </div>
          ) : (
            <div key={i} className="max-w-[92%] rounded-2xl rounded-bl-sm bg-white px-3 py-2 text-sm shadow-sm">
              <p className="font-semibold">{m.reply.title}</p>
              {m.reply.lines.map((l, j) => (
                <p key={j} className="mt-1 text-slate-700 tabular-nums">
                  {l}
                </p>
              ))}
              {m.reply.tips.map((t, j) => (
                <p key={j} className="mt-1.5 rounded-lg bg-teal-50 px-2 py-1 text-teal-900">
                  💡 {t}
                </p>
              ))}
              {(m.ask || i === 0) && (
                <a
                  href={claudeUrl(input, m.ask ?? '')}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 block rounded-lg border border-teal-700 py-1.5 text-center font-semibold text-teal-700"
                >
                  🤖 Claude에게 물어보기
                </a>
              )}
            </div>
          ),
        )}
        <div ref={end} />
      </div>
      <div className="sticky bottom-0 -mx-4 border-t border-slate-200 bg-slate-50/95 px-4 pt-2 pb-1 backdrop-blur">
        <div className="mb-2 flex gap-1.5 overflow-x-auto pb-1">
          {COMMANDS.map((c) => (
            <button key={c.id} onClick={() => ask(c.id)} className="shrink-0 rounded-full border border-teal-700 bg-white px-3 py-1 text-sm text-teal-700">
              {c.icon} {c.label}
            </button>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            send()
          }}
          className="flex gap-2"
        >
          <input
            id="coach-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="예: 이번 주 어때? 내일 뭐 뛰지?"
            className="flex-1 rounded-full border border-slate-300 bg-white px-3 py-2 text-sm"
            enterKeyHint="send"
          />
          <button type="submit" disabled={!text.trim()} className="rounded-full bg-teal-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">
            보내기
          </button>
        </form>
      </div>
    </div>
  )
}
