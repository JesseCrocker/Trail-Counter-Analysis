/** App notices (state.notices) rendered as banners with their actions and a dismiss button. */
import { useState } from 'react'
import type { Notice } from '../../state/api'
import { useApp } from '../../state/store'
import { Banner, Button } from '../primitives'
import './shell.css'

const DETAIL_LIMIT = 6

function NoticeDetails({ details }: { details: string[] }) {
  const [all, setAll] = useState(false)
  const shown = all ? details : details.slice(0, DETAIL_LIMIT)
  return (
    <>
      <ul className="notice-details">
        {shown.map((d, i) => (
          <li key={i}>{d}</li>
        ))}
      </ul>
      {details.length > DETAIL_LIMIT && (
        <button type="button" className="notice-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${details.length}`}
        </button>
      )}
    </>
  )
}

function NoticeBanner({ notice }: { notice: Notice }) {
  const { actions } = useApp()
  const hasBody = !!notice.body || !!notice.details?.length
  return (
    <Banner
      level={notice.level}
      title={notice.title}
      onDismiss={notice.dismissible ? () => actions.dismissNotice(notice.id) : undefined}
      actions={
        notice.actions?.length
          ? notice.actions.map((a) => (
              <Button key={a.label} size="sm" variant={a.primary ? 'primary' : 'secondary'} onClick={a.run}>
                {a.label}
              </Button>
            ))
          : undefined
      }
    >
      {hasBody ? (
        <>
          {notice.body && <p className="notice-body">{notice.body}</p>}
          {notice.details?.length ? <NoticeDetails details={notice.details} /> : null}
        </>
      ) : undefined}
    </Banner>
  )
}

export function Notices() {
  const { state } = useApp()
  if (state.notices.length === 0) return null
  return (
    <div className="notices" aria-label="Messages" role="region">
      {state.notices.map((n) => (
        <NoticeBanner key={n.id} notice={n} />
      ))}
    </div>
  )
}
