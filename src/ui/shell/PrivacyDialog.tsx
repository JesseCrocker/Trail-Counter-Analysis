/** Privacy policy (SPEC §1.2), opened from the footer. A dialog, not a page, so reading it never drops loaded files. */
import { CONTACT_EMAIL } from '../../lib/version'
import { Button, Dialog } from '../primitives'
import './shell.css'

export function PrivacyDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      title="Privacy policy"
      onClose={onClose}
      actions={
        <Button onClick={onClose} data-autofocus="">
          Close
        </Button>
      }
    >
      <div className="privacy">
        <p className="privacy-lead">This tool does not collect or store any data.</p>
        <ul className="privacy-list">
          <li>Your files are read by this page in your browser. They are never uploaded or sent anywhere.</li>
          <li>There are no accounts, cookies, analytics or trackers, and the page makes no network requests after it loads.</li>
          <li>
            Nothing is kept after you close the page. The only thing remembered is your light or dark theme choice, which
            your browser keeps on your own device.
          </li>
          <li>
            The website host may log standard request details, such as IP address and browser type, when the page loads.
            This tool never sees them.
          </li>
        </ul>
        <p>
          Questions? Email{' '}
          {/* target="_blank" avoids a false "Leave site?" prompt in Chromium (see Footer). */}
          <a href={`mailto:${CONTACT_EMAIL}`} target="_blank" rel="noopener noreferrer">
            {CONTACT_EMAIL}
          </a>
          .
        </p>
      </div>
    </Dialog>
  )
}
