/**
 * App layout (SPEC §7.1): TopBar (sticky) · Notices · Landing (no files) · Data · Sites · Exclusions · Season ·
 * Report · Footer, plus the restore dialog and the page-wide drop target.
 */
import { useEffect, useRef } from 'react'
import { useApp } from './state/store'
import { DataCard } from './ui/data/DataCard'
import { RejectedAnnouncer } from './ui/data/FileList'
import { WindowDrop } from './ui/data/WindowDrop'
import { ExclusionsCard } from './ui/exclusions/ExclusionsCard'
import { Report } from './ui/report/Report'
import { SeasonCard } from './ui/season/SeasonCard'
import { Footer } from './ui/shell/Footer'
import { Landing } from './ui/shell/Landing'
import { Notices } from './ui/shell/Notices'
import { RestoreDialog } from './ui/shell/RestoreDialog'
import { TopBar } from './ui/shell/TopBar'
import { SitesCard } from './ui/sites/SitesCard'

export function App() {
  const { state } = useApp()
  const hasData = state.snapshot !== null

  // The landing (and the button that had focus) is replaced when data first appears: start at the top, and keep
  // keyboard focus in the page instead of losing it to <body>.
  const hadData = useRef(hasData)
  useEffect(() => {
    if (hasData && !hadData.current) {
      window.scrollTo({ top: 0 })
      if (document.activeElement === document.body || !document.activeElement) {
        document.getElementById('main')?.focus({ preventScroll: true })
      }
    }
    hadData.current = hasData
  }, [hasData])

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <TopBar />
      <main id="main" className="app-main" tabIndex={-1}>
        <Notices />
        {!hasData && <Landing />}
        {hasData && (
          <>
            <DataCard />
            <SitesCard />
            <ExclusionsCard />
            <SeasonCard />
            <Report />
          </>
        )}
      </main>
      <Footer />
      <RestoreDialog />
      <WindowDrop />
      <RejectedAnnouncer />
    </div>
  )
}
