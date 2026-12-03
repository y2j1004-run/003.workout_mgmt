import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { createBackup } from '../db/backup'
import { db } from '../db/db'
import { TREDICT_FORMAT } from '../import/tredict'
import { getSyncConfig, setSyncConfig, syncTredict, validRepo } from './tredictSync'

const FILE = JSON.stringify({
  format: TREDICT_FORMAT,
  exportedAt: '2026-12-03T11:00:00+00:00',
  activities: `id,date,sportType,subSportType,title,notes,summary.duration,summary.distance,summary.heartrate,timezone
a1,2026-12-02T21:30:58.155Z,running,generic,,,5005,14712.78,132,Etc/GMT-9
`,
  sleep: { '20261202': 22140 },
})

interface Call {
  url: string
  headers: Record<string, string>
}

function fakeFetch(responses: Response[], calls: Call[]) {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> })
    return responses.shift()!
  }) as unknown as typeof fetch
}

const ok = () => new Response(FILE, { status: 200, headers: { ETag: '"v1"' } })
const now = new Date('2026-12-03T12:00:00Z')

beforeEach(async () => {
  await Promise.all([db.days.clear(), db.meta.clear(), db.sleep.clear()])
})

describe('tredict auto sync', () => {
  it('does nothing until a repository and token are set', async () => {
    const calls: Call[] = []
    expect(await syncTredict({ fetchFn: fakeFetch([], calls), now })).toBeUndefined()
    expect(calls).toEqual([])
  })

  it('reads the private file with the token, merges it, and remembers the ETag', async () => {
    await setSyncConfig({ repo: 'me/workout-data', token: 'github_pat_secret_value_123' })
    const calls: Call[] = []
    const msg = await syncTredict({ fetchFn: fakeFetch([ok()], calls), now })
    expect(msg).toContain('새로 1')
    expect(calls[0].url).toBe('https://api.github.com/repos/me/workout-data/contents/tredict/latest.json')
    expect(calls[0].headers.Authorization).toBe('Bearer github_pat_secret_value_123')
    expect((await db.days.get('2026-12-03'))!.activities[0].distanceKm).toBe(14.71)
    expect((await db.sleep.get('2026-12-02'))!.minutes).toBe(369)
    const cfg = (await getSyncConfig())!
    expect([cfg.etag, cfg.lastSyncAt, cfg.lastExportedAt, cfg.lastError]).toEqual(['"v1"', now.toISOString(), '2026-12-03T11:00:00+00:00', undefined])
  })

  it('waits between checks, sends the ETag, and is quiet when nothing changed', async () => {
    await setSyncConfig({ repo: 'me/workout-data', token: 'github_pat_secret_value_123', etag: '"v1"', lastCheckAt: '2026-12-03T11:55:00Z' })
    const calls: Call[] = []
    expect(await syncTredict({ fetchFn: fakeFetch([], calls), now })).toBeUndefined()
    const later = new Date('2026-12-03T12:30:00Z')
    expect(await syncTredict({ fetchFn: fakeFetch([new Response(null, { status: 304 })], calls), now: later })).toBe('새 기록이 없어요.')
    expect(calls[0].headers['If-None-Match']).toBe('"v1"')
  })

  it('explains a bad token and keeps trying later', async () => {
    await setSyncConfig({ repo: 'me/workout-data', token: 'github_pat_wrong_token_00000' })
    const msg = await syncTredict({ fetchFn: fakeFetch([new Response('{}', { status: 401 })], []), now })
    expect(msg).toContain('토큰')
    expect((await getSyncConfig())!.lastError).toContain('토큰')
    expect(await syncTredict({ fetchFn: fakeFetch([new Response('nope', { status: 200 })], []), now, force: true })).toContain('형식')
  })

  it('never puts the token in a backup', async () => {
    await setSyncConfig({ repo: 'me/workout-data', token: 'github_pat_secret_value_123' })
    expect(JSON.stringify(await createBackup())).not.toContain('github_pat')
  })

  it('checks the repository name', () => {
    expect(validRepo('y2j1004-run/workout-data')).toBe(true)
    expect(validRepo('workout-data')).toBe(false)
    expect(validRepo('a/b/c')).toBe(false)
  })
})
