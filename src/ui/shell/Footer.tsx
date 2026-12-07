/** Footer on every screen (SPEC §1.1): compatibility sentence, disclaimer, licence and version. No links. */
import { APP_NAME, APP_VERSION, COMPAT_SENTENCE, DISCLAIMER } from '../../lib/version'
import './shell.css'

export function Footer() {
  return (
    <footer className="app-footer">
      <div className="app-footer-inner">
        <p className="footer-compat">{COMPAT_SENTENCE}</p>
        <p className="footer-disclaimer">{DISCLAIMER}</p>
        <p className="footer-meta">
          {APP_NAME} {APP_VERSION} · MIT licence · Works entirely in your browser
        </p>
      </div>
    </footer>
  )
}
