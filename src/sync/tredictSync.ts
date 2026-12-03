// Automatic Garmin sync: a scheduled Claude task writes Tredict data twice a day to a private GitHub
// repository (tredict/latest.json); the app reads it with a read-only token kept only on this phone
// (never in backups) and merges it like the manual Tredict import.

import { db, saveGarmin, saveSleepTotals } from '../db/db'
import { parseTredictExport } from '../import/tredict'

const KEY = 'tredictSync'
export const SYNC_PATH = 'tredict/latest.json'
/** don't ask GitHub more often than this when the app is opened again and again */
const MIN_INTERVAL_MS = 15 * 60_000

export interface SyncConfig {
  /** "owner/name" of the private repository */
  repo: string
  token: string
  etag?: string
  lastCheckAt?: string
  lastSyncAt?: string
  /** exportedAt of the file last merged */
  lastExportedAt?: string
  lastResult?: string
  lastError?: string
}

export async function getSyncConfig(): Promise<SyncConfig | undefined> {
  return (await db.meta.get(KEY))?.value as SyncConfig | undefined
}

export async function setSyncConfig(c: SyncConfig | undefined) {
  if (c) await db.meta.put({ key: KEY, value: c })
  else await db.meta.delete(KEY)
}

export const validRepo = (repo: string) => /^[\w.-]+\/[\w.-]+$/.test(repo.trim())

type Fetch = typeof fetch

/**
 * Checks the repository for a new file and merges it. `force` skips the interval and the ETag.
 * Returns a short Korean message for the screen.
 */
export async function syncTredict(opts: { force?: boolean; fetchFn?: Fetch; now?: Date } = {}): Promise<string | undefined> {
  const cfg = await getSyncConfig()
  if (!cfg?.repo || !cfg.token) return undefined
  const now = opts.now ?? new Date()
  if (!opts.force && cfg.lastCheckAt && now.getTime() - Date.parse(cfg.lastCheckAt) < MIN_INTERVAL_MS) return undefined
  const f = opts.fetchFn ?? fetch
  const save = (patch: Partial<SyncConfig>) => setSyncConfig({ ...cfg, lastCheckAt: now.toISOString(), ...patch })
  let res: Response
  try {
    res = await f(`https://api.github.com/repos/${cfg.repo.trim()}/contents/${SYNC_PATH}`, {
      headers: {
        Authorization: `Bearer ${cfg.token.trim()}`,
        Accept: 'application/vnd.github.raw+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(cfg.etag && !opts.force ? { 'If-None-Match': cfg.etag } : {}),
      },
      cache: 'no-store',
    })
  } catch {
    await save({ lastError: '인터넷에 연결되지 않았어요.' })
    return '인터넷에 연결되지 않아 다음에 다시 확인할게요.'
  }
  if (res.status === 304) {
    await save({ lastError: undefined })
    return '새 기록이 없어요.'
  }
  if (!res.ok) {
    const why =
      res.status === 401
        ? '토큰이 틀렸거나 만료됐어요.'
        : res.status === 403 || res.status === 404
          ? '저장소를 찾을 수 없거나 토큰에 읽기 권한이 없어요.'
          : `GitHub 응답 ${res.status}`
    await save({ lastError: why })
    return `동기화하지 못했어요: ${why}`
  }
  const data = parseTredictExport(await res.text())
  if (!data) {
    await save({ lastError: '저장소의 파일 형식이 달라요.' })
    return '동기화하지 못했어요: 저장소의 파일 형식이 달라요.'
  }
  const g = await saveGarmin(data.activities)
  const s = await saveSleepTotals(data.sleep)
  const result = `러닝·걷기 새로 ${g.added} · 합침 ${g.matched} · 갱신 ${g.updated}, 수면 ${s.added + s.updated}밤`
  await save({ etag: res.headers.get('ETag') ?? undefined, lastSyncAt: now.toISOString(), lastExportedAt: data.exportedAt, lastResult: result, lastError: undefined })
  return `가민 기록을 가져왔어요. ${result}`
}
