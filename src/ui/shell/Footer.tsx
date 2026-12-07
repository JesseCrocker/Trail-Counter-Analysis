/**
 * Footer on every screen (SPEC §1.1, §1.2): compatibility sentence, disclaimer, licence and version, then links to
 * contact, the privacy policy and the source code. Never a link to the manufacturer.
 */
import { useState } from 'react'
import { APP_NAME, APP_VERSION, COMPAT_SENTENCE, CONTACT_EMAIL, DISCLAIMER, SOURCE_URL } from '../../lib/version'
import { VisuallyHidden } from '../primitives'
import { PrivacyDialog } from './PrivacyDialog'
import './shell.css'

export function Footer() {
  const [privacyOpen, setPrivacyOpen] = useState(false)
  return (
    <>
      <footer className="app-footer">
        <div className="app-footer-inner">
          <p className="footer-compat">{COMPAT_SENTENCE}</p>
          <p className="footer-disclaimer">{DISCLAIMER}</p>
          <p className="footer-meta">
            {APP_NAME} {APP_VERSION} · MIT licence · Works entirely in your browser
          </p>
          <nav aria-label="Footer links">
            <ul className="footer-links">
              <li>
                {/* target="_blank": a same-tab mailto: fires beforeunload in Chromium, so "Leave site?" would appear
                    whenever there are unsaved changes. */}
                <a className="footer-link" href={`mailto:${CONTACT_EMAIL}`} target="_blank" rel="noopener noreferrer">
                  Contact
                </a>
              </li>
              <li>
                <button type="button" className="footer-link" onClick={() => setPrivacyOpen(true)}>
                  Privacy policy
                </button>
              </li>
              <li>
                {/* A new tab: leaving this page would drop every loaded file. */}
                <a className="footer-link" href={SOURCE_URL} target="_blank" rel="noopener noreferrer">
                  GitHub
                  <VisuallyHidden> (opens in a new tab)</VisuallyHidden>
                </a>
              </li>
            </ul>
          </nav>
        </div>
      </footer>
      <PrivacyDialog open={privacyOpen} onClose={() => setPrivacyOpen(false)} />
    </>
  )
}
