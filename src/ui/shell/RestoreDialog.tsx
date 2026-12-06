/** Choice shown when a project is dropped while non-default settings are open (SPEC §7.2). */
import { plural, savedAtLabel } from '../../state/logic'
import { useApp } from '../../state/store'
import { Icon } from '../icons'
import { Button, Dialog } from '../primitives'
import './shell.css'

export function RestoreDialog() {
  const { state, actions } = useApp()
  const req = state.restoreRequest
  const saved = savedAtLabel(req?.savedAt)
  return (
    <Dialog
      open={req !== null}
      title="Open this saved project?"
      onClose={() => actions.resolveRestore('cancel')}
      actions={
        // Focus starts on Cancel, so Enter never replaces the open project by accident.
        <Button variant="ghost" onClick={() => actions.resolveRestore('cancel')} data-autofocus="">
          Cancel
        </Button>
      }
    >
      {req && (
        <div className="restore">
          <p>
            You added the saved project <strong>{req.projectName}</strong>
            {saved ? ` (saved ${saved})` : ''}, which has {plural(req.fileCount, 'data file')}. Other settings are
            already open. What would you like to do?
          </p>
          <div className="restore-choices">
            <button type="button" className="restore-choice" onClick={() => actions.resolveRestore('open')}>
              <Icon name="folder" size={20} />
              <span className="restore-choice-text">
                <span className="restore-choice-title">Open this project</span>
                <span className="restore-choice-help">
                  (replaces current settings and files{state.dirty ? '; your unsaved changes will be lost' : ''})
                </span>
              </span>
            </button>
            <button type="button" className="restore-choice" onClick={() => actions.resolveRestore('add-data')}>
              <Icon name="plus" size={20} />
              <span className="restore-choice-text">
                <span className="restore-choice-title">Add its data files only</span>
                <span className="restore-choice-help">Keeps your current settings and adds the project's counter files.</span>
              </span>
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}
