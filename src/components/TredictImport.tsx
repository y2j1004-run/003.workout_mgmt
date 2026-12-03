import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { db, saveGarmin, saveSleepTotals } from '../db/db'
import { mergeGarmin, type GarminMergeStats } from '../import/mergeGarmin'
import { parseTredictExport, type TredictExport } from '../import/tredict'
import { getSyncConfig, setSyncConfig, syncTredict, validRepo } from '../sync/tredictSync'

/** Imports the file Claude makes from Tredict: Garmin activities and nightly sleep. */
export default function TredictImport() {
  const [data, setData] = useState<TredictExport>()
  const [preview, setPreview] = useState<GarminMergeStats>()
  const [msg, setMsg] = useState('')
  const [saving, setSaving] = useState(false)

  const load = async (file?: File) => {
    if (!file) return
    setMsg('')
    const d = parseTredictExport(await file.text())
    if (!d) {
      setData(undefined)
      setMsg('Tredict 파일이 아니에요. Claude가 만들어 준 tredict-….json 파일을 골라 주세요.')
      return
    }
    setData(d)
    const dates = [...new Set(d.activities.map((a) => a.date))]
    const existing = (await db.days.bulkGet(dates)).filter((x) => !!x)
    setPreview(
      mergeGarmin(existing, d.activities, (date) => ({
        date,
        activities: [],
        metrics: {},
        stretching: false,
        rest: false,
        notes: [],
        issues: [],
        raw: [],
      })).stats,
    )
  }

  const save = async () => {
    if (!data) return
    setSaving(true)
    try {
      const g = await saveGarmin(data.activities)
      const s = await saveSleepTotals(data.sleep)
      setMsg(
        `저장했습니다. 러닝·걷기: 기존 기록에 합침 ${g.matched} · 새로 ${g.added} · 갱신 ${g.updated}, 웨이트 ${g.strengthDays}일. ` +
          `수면: 새로 ${s.added} · 갱신 ${s.updated}${s.kept ? ` · 삼성 헬스 기록 유지 ${s.kept}` : ''}밤.`,
      )
      setData(undefined)
      setPreview(undefined)
    } catch (e) {
      setMsg(`저장하지 못했습니다: ${e instanceof Error ? e.message : e}`)
    } finally {
      setSaving(false)
    }
  }

  const acts = data?.activities ?? []
  const count = (k: string) => acts.filter((a) => a.kind === k).length
  const range = (dates: string[]) => (dates.length ? `${dates[0]} ~ ${dates.at(-1)}` : '없음')

  return (
    <div className="rounded-xl bg-white p-4 shadow-sm">
      <h2 className="mb-1 font-semibold">Tredict 가져오기 (가민 자동 연동)</h2>
      <AutoSync />
      <p className="mt-4 mb-3 text-sm text-slate-500">
        <b>파일로 직접 넣기:</b> Claude에게 “Tredict 기록 앱용 파일로 만들어줘”라고 하면 받는 <code>tredict-….json</code> 파일을 고르세요. 가민 CSV와 똑같이 합쳐지고, 같은 파일을 다시 넣어도 중복되지 않아요.
      </p>
      <label className="block cursor-pointer rounded-lg border border-teal-700 py-2 text-center font-semibold text-teal-700">
        파일 고르기
        <input id="tredict-file" type="file" accept=".json,application/json" className="hidden" onChange={(e) => load(e.target.files?.[0])} />
      </label>
      {data && (
        <div className="mt-3 space-y-2 text-sm">
          <p className="tabular-nums">
            🏃 활동 {acts.length}개 · {range(acts.map((a) => a.date))}
            <br />
            <span className="text-slate-600">
              러닝 {count('run')} · 걷기·등산 {count('walk')} · 웨이트 {count('strength')} · 기타 {count('other')}
            </span>
          </p>
          <p className="tabular-nums">
            😴 수면 {data.sleep.length}밤 · {range(data.sleep.map((n) => n.date))}
          </p>
          {preview && (
            <p className="tabular-nums text-slate-600">
              저장하면: 기존 러닝에 합침 {preview.matched} · 새 러닝 {preview.added} · 이미 가져온 활동 갱신 {preview.updated} · 웨이트 표시 {preview.strengthDays}일 · 건너뜀 {preview.ignored}
            </p>
          )}
          <button onClick={save} disabled={saving || (!acts.length && !data.sleep.length)} className="w-full rounded-lg bg-teal-700 py-2 font-semibold text-white disabled:opacity-40">
            {saving ? '저장하는 중…' : '합쳐서 저장'}
          </button>
        </div>
      )}
      {msg && <p className="mt-2 text-sm text-teal-700">{msg}</p>}
    </div>
  )
}

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')

/** Private repository + read-only token; the app then pulls new Garmin data by itself when opened. */
function AutoSync() {
  const cfg = useLiveQuery(getSyncConfig, [], null)
  const [repo, setRepo] = useState('y2j1004-run/workout-data')
  const [token, setToken] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  if (cfg === null) return null

  const run = async () => {
    setBusy(true)
    setMsg((await syncTredict({ force: true })) ?? '')
    setBusy(false)
  }

  if (cfg) {
    return (
      <div className="rounded-lg bg-teal-50 p-3 text-sm">
        <p className="font-semibold text-teal-800">🔄 자동 동기화 켜짐</p>
        <p className="mt-1 text-xs text-slate-600">
          Claude가 매일 오전 8시·저녁 8시쯤 Tredict 기록을 <code>{cfg.repo}</code>에 올리고, 앱을 열 때마다 새 기록이 있으면 자동으로 합쳐요.
        </p>
        <p className="mt-1 text-xs text-slate-600 tabular-nums">
          {cfg.lastSyncAt ? `마지막으로 가져옴: ${when(cfg.lastSyncAt)}${cfg.lastExportedAt ? ` (Tredict ${when(cfg.lastExportedAt)} 기록)` : ''}` : '아직 가져온 기록이 없어요.'}
          {cfg.lastResult && <><br />{cfg.lastResult}</>}
        </p>
        {cfg.lastError && <p className="mt-1 text-xs text-amber-700">⚠️ {cfg.lastError}</p>}
        <div className="mt-2 flex gap-2">
          <button onClick={run} disabled={busy} className="flex-1 rounded-lg bg-teal-700 py-1.5 font-semibold text-white disabled:opacity-40">
            {busy ? '확인하는 중…' : '지금 동기화'}
          </button>
          <button
            onClick={async () => {
              if (confirm('자동 동기화를 끄고 이 휴대폰에서 토큰을 지울까요? 가져온 기록은 그대로 남아요.')) await setSyncConfig(undefined)
            }}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-slate-600"
          >
            끄기
          </button>
        </div>
        {msg && <p className="mt-2 text-xs text-teal-700">{msg}</p>}
      </div>
    )
  }

  return (
    <div className="rounded-lg bg-slate-50 p-3 text-sm">
      <p className="font-semibold">🔄 자동 동기화 설정</p>
      <p className="mt-1 text-xs text-slate-600">
        Claude가 하루 두 번 비공개 저장소에 올리는 기록을 앱이 알아서 가져와요. GitHub에서 이 저장소만 <b>읽기 전용</b>으로 볼 수 있는 토큰을 만들어 넣으세요. 토큰은 이 휴대폰에만 저장되고 백업 파일에도
        들어가지 않아요.
      </p>
      <label className="mt-2 block text-xs text-slate-500">
        저장소
        <input value={repo} onChange={(e) => setRepo(e.target.value)} className="mt-0.5 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" autoCapitalize="none" spellCheck={false} />
      </label>
      <label className="mt-2 block text-xs text-slate-500">
        토큰 (github_pat_…)
        <input
          id="sync-token"
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          className="mt-0.5 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <button
        disabled={busy || !validRepo(repo) || token.trim().length < 20}
        onClick={async () => {
          await setSyncConfig({ repo: repo.trim(), token: token.trim() })
          setToken('')
          await run()
        }}
        className="mt-2 w-full rounded-lg bg-teal-700 py-2 font-semibold text-white disabled:opacity-40"
      >
        {busy ? '확인하는 중…' : '저장하고 지금 가져오기'}
      </button>
      {msg && <p className="mt-2 text-xs text-teal-700">{msg}</p>}
    </div>
  )
}
