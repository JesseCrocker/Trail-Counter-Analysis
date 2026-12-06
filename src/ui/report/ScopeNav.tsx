/**
 * Scope switcher (SPEC §7.1, §7.6): All sites first, then each site. Tabs (arrow keys move between them) on wide
 * screens with up to 6 scopes; a select menu below 640px or above 6 scopes.
 */
import { useRef, type KeyboardEvent } from 'react'
import type { ScopeAnalysis } from '../../lib/types'
import { Select } from '../primitives'
import { scopeTabId } from './reportLogic'

export function ScopeNav({
  scopes,
  value,
  onChange,
  tabs,
  idBase,
  panelId,
}: {
  scopes: ScopeAnalysis[]
  value: string
  onChange: (scope: string) => void
  tabs: boolean
  idBase: string
  panelId: string
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  if (!tabs) {
    return (
      <div className="report-scope-select">
        <Select label="Show the report for" value={value} onChange={onChange} options={scopes.map((s) => ({ value: s.scope, label: s.label }))} />
      </div>
    )
  }
  const current = Math.max(
    0,
    scopes.findIndex((s) => s.scope === value),
  )
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    let next = -1
    if (e.key === 'ArrowRight') next = (current + 1) % scopes.length
    else if (e.key === 'ArrowLeft') next = (current - 1 + scopes.length) % scopes.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = scopes.length - 1
    if (next < 0) return
    e.preventDefault()
    onChange(scopes[next].scope)
    refs.current[next]?.focus()
  }
  return (
    <div className="report-tabs" role="tablist" aria-label="Report for">
      {scopes.map((s, i) => {
        const selected = i === current
        return (
          <button
            key={s.scope}
            ref={(el) => {
              refs.current[i] = el
            }}
            type="button"
            role="tab"
            id={scopeTabId(idBase, i)}
            className="report-tab"
            aria-selected={selected}
            aria-controls={panelId}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(s.scope)}
            onKeyDown={onKey}
          >
            {s.label}
          </button>
        )
      })}
    </div>
  )
}
