/** Landing (SPEC §7.1): three steps, the drop zone, "Returning?" line, privacy note, synthetic example data. */
import { useApp } from '../../state/store'
import { DropZone } from '../data/DropZone'
import { RejectedFiles } from '../data/FileList'
import { Icon } from '../icons'
import { Button } from '../primitives'
import './shell.css'

const STEPS = ['Add counter files or your saved project', 'Check sites and settings', 'View and download reports']

export function Landing() {
  const { state, actions } = useApp()
  const busy = state.loading !== null
  return (
    <section className="landing" aria-labelledby="landing-title">
      <div className="landing-intro">
        <h2 className="landing-title" id="landing-title">
          See how your trails are used
        </h2>
        <p className="landing-lead">
          Load the text files downloaded from your trail counters to see users per hour, day of the week, week, month
          and season, then download charts and spreadsheets.
        </p>
      </div>

      <ol className="landing-steps">
        {STEPS.map((s, i) => (
          <li key={s} className="landing-step">
            <span className="landing-step-num" aria-hidden="true">
              {i + 1}
            </span>
            <span>{s}</span>
          </li>
        ))}
      </ol>

      <DropZone />
      <RejectedFiles />

      <div className="landing-more">
        <p className="landing-returning">
          <Icon name="save" size={18} />
          <span>
            <strong>Returning?</strong> Drop your saved project file (.zip) first.
          </span>
        </p>
        <div className="landing-sample">
          <Button icon="sparkle" onClick={() => void actions.loadSample()} disabled={busy}>
            Try with synthetic example data
          </Button>
          <span className="landing-sample-help">Made-up counts for three trails, to explore before using your own files.</span>
        </div>
      </div>

      <p className="landing-privacy">
        <Icon name="eye-off" size={18} />
        <span>
          Your files stay on your computer. They are read by this page in your browser and never uploaded. Nothing is
          kept after you close the page, so save a project file to pick up where you left off.
        </span>
      </p>
    </section>
  )
}
