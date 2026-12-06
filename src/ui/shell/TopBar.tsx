/** Sticky top bar (SPEC §7.1): app name, editable project name, unsaved indicator, Save project, theme toggle. */
import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { DEFAULT_PROJECT_NAME } from '../../lib/config'
import { normalizeName } from '../../lib/names'
import { APP_NAME } from '../../lib/version'
import type { Theme } from '../../state/api'
import { useApp } from '../../state/store'
import { Icon, type IconName } from '../icons'
import { Button } from '../primitives'
import './shell.css'

/** Simple generic mark: a trail winding between two hills. */
function AppMark() {
  return (
    <svg className="topbar-mark" width="28" height="28" viewBox="0 0 28 28" aria-hidden="true" focusable="false">
      <rect width="28" height="28" rx="7" className="topbar-mark-bg" />
      <path d="M3 21 10 11l4 5 3-3.5L25 21" className="topbar-mark-hills" />
      <path d="M8 25c3-2.5 9-1.5 12-5" className="topbar-mark-trail" />
    </svg>
  )
}

function ProjectName() {
  const { state, actions } = useApp()
  const name = state.config.projectName
  const [draft, setDraft] = useState<string | null>(null)
  // When the name changes from outside while the box has focus (a restored project brings its own name), drop the
  // draft so the blur that follows doesn't write the old name back over it and mark the project unsaved.
  const [seenName, setSeenName] = useState(name)
  if (name !== seenName) {
    setSeenName(name)
    if (draft !== null) setDraft(null)
  }
  const cancelled = useRef(false)
  const id = useId()
  const value = draft ?? name

  const commit = () => {
    if (draft === null) return
    const v = normalizeName(draft)
    setDraft(null)
    if (cancelled.current) {
      cancelled.current = false
      return
    }
    const next = v || DEFAULT_PROJECT_NAME
    if (next !== name) actions.updateConfig((c) => ({ ...c, projectName: next }))
  }

  return (
    <div className="project-name">
      <label htmlFor={id} className="visually-hidden">
        Project name
      </label>
      <input
        id={id}
        className="project-name-input"
        value={value}
        maxLength={120}
        spellCheck={false}
        autoComplete="off"
        style={{ width: `${Math.min(Math.max(value.length + 2, 10), 40)}ch` }}
        onFocus={() => setDraft(name)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            cancelled.current = true
            e.currentTarget.blur()
          }
        }}
        title="Project name (used in file names when you save or download)"
      />
      <Icon name="edit" size={15} className="project-name-icon" />
    </div>
  )
}

const THEMES: { value: Theme; label: string; icon: IconName }[] = [
  { value: 'system', label: 'Match system theme', icon: 'monitor' },
  { value: 'light', label: 'Light theme', icon: 'sun' },
  { value: 'dark', label: 'Dark theme', icon: 'moon' },
]

function ThemeToggle() {
  const { state, actions } = useApp()
  return (
    <div className="theme-toggle" role="group" aria-label="Theme">
      {THEMES.map((t) => {
        const active = state.theme === t.value
        return (
          <button
            key={t.value}
            type="button"
            className={`theme-btn${active ? ' is-active' : ''}`}
            aria-pressed={active}
            aria-label={t.label}
            title={t.label}
            onClick={() => actions.setTheme(t.value)}
          >
            <Icon name={t.icon} size={16} />
          </button>
        )
      })}
    </div>
  )
}

/**
 * Keep `scroll-padding-top` equal to the part of the sticky bar that stays on screen, so scrolling to a card (notice
 * actions, keyboard focus, in-page links) never hides its heading under the bar. On phones the bar sticks at a
 * negative `top` (its first row scrolls away), so the pinned part is its height plus that offset.
 */
function useStickyScrollPadding(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof window === 'undefined') return
    const root = document.documentElement
    const update = () => {
      const top = parseFloat(getComputedStyle(el).top) || 0
      const pinned = Math.max(0, el.offsetHeight + Math.min(0, top))
      root.style.scrollPaddingTop = `${Math.ceil(pinned) + 12}px`
    }
    update()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    ro?.observe(el)
    window.addEventListener('resize', update)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', update)
      root.style.scrollPaddingTop = ''
    }
  }, [ref])
}

export function TopBar() {
  const { state, actions } = useApp()
  const hasFiles = state.snapshot !== null
  const [saving, setSaving] = useState(false)
  const headerRef = useRef<HTMLElement>(null)
  useStickyScrollPadding(headerRef)

  const save = async () => {
    setSaving(true)
    try {
      await actions.saveProject()
    } finally {
      setSaving(false)
    }
  }

  return (
    <header className="topbar" ref={headerRef}>
      <div className="topbar-inner">
        <div className="topbar-brand">
          <AppMark />
          <h1 className="topbar-app">{APP_NAME}</h1>
        </div>
        <div className="topbar-project">
          <ProjectName />
          <span className="topbar-status" aria-live="polite">
            {hasFiles && state.dirty ? (
              <span className="topbar-dirty">
                <span className="topbar-dirty-dot" aria-hidden="true" />
                Unsaved changes
              </span>
            ) : hasFiles && state.lastSave ? (
              <span className="topbar-saved">
                <Icon name="check" size={14} />
                Saved
              </span>
            ) : null}
          </span>
        </div>
        <div className="topbar-actions">
          <Button
            variant="primary"
            icon="save"
            onClick={() => void save()}
            disabled={!hasFiles || saving}
            title={hasFiles ? 'Download a project file (.zip) with your files and settings' : 'Add files first'}
          >
            {saving ? 'Saving…' : 'Save project'}
          </Button>
          <ThemeToggle />
        </div>
      </div>
    </header>
  )
}
