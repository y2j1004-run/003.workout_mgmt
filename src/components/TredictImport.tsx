import { useState } from 'react'
import { db, saveGarmin, saveSleepTotals } from '../db/db'
import { mergeGarmin, type GarminMergeStats } from '../import/mergeGarmin'
import { parseTredictExport, type TredictExport } from '../import/tredict'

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
      <p className="mb-3 text-sm text-slate-500">
        Claude에게 <b>“Tredict 기록 앱용 파일로 만들어줘”</b>라고 하면 받는 <code>tredict-….json</code> 파일을 고르세요. 가민 활동(거리·시간·심박·케이던스)과 수면이 들어와요. 가민 CSV와 똑같이
        합쳐지고, 같은 파일을 다시 넣어도 중복되지 않아요.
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
