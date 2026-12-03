import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useState } from 'react'
import { BACKUP_REMIND_DAYS, daysSince } from './components/BackupRestore'
import { lastBackupAt } from './db/backup'
import { db } from './db/db'
import { syncTredict } from './sync/tredictSync'
import TabBar, { type Tab } from './components/TabBar'
import UpdateBanner from './components/UpdateBanner'
import Home from './pages/Home'
import Workout from './pages/Workout'
import InBody from './pages/InBody'
import Stats from './pages/Stats'
import Settings from './pages/Settings'
import Coach from './pages/Coach'

const pages: Record<Tab, () => React.ReactNode> = {
  home: Home,
  workout: Workout,
  inbody: InBody,
  stats: Stats,
  coach: Coach,
  settings: Settings,
}

export default function App() {
  const [tab, setTab] = useState<Tab>('home')
  const Page = pages[tab]
  // a dot on 설정 while there is data that hasn't been backed up for a week
  // pull new Garmin data from the private sync repository when the app is opened or comes back to the front
  useEffect(() => {
    const sync = () => {
      if (document.visibilityState === 'visible') syncTredict().catch(() => {})
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [])
  const backupDue = useLiveQuery(async () => {
    if (!(await db.days.count())) return false
    const age = daysSince(await lastBackupAt())
    return age == null || age >= BACKUP_REMIND_DAYS
  })

  return (
    <div className="mx-auto flex h-full max-w-md flex-col">
      <UpdateBanner />
      <main className="flex-1 overflow-y-auto px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-4">
        <Page />
      </main>
      <TabBar current={tab} onChange={setTab} badge={backupDue ? 'settings' : undefined} />
    </div>
  )
}
