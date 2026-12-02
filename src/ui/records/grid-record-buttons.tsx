import { useEffect, useState } from 'react'
import type { EntitySchema, RecordRow } from '../../domains/records/contracts'
import { RECORD_SCHEMA_ENTITY_ID } from '../../domains/records/contracts'
import { recordButtonAction, type RecordButton } from '../../domains/records/record-button'
import { useCommand } from '../shared/api'
import { CommandFeedback } from '../shared/presentation'
import { recordLabel } from './record-label'
import { ViewSheet } from './view-sheet'

export function useGridRecordButtons(schema: EntitySchema, hasButtons: boolean) {
  const command = useCommand<RecordRow>(hasButtons ? `grid-button:${schema.appId}:${schema.id}` : undefined)
  const [confirming, setConfirming] = useState<{ button: RecordButton; row: RecordRow } | null>(null)
  const busy = ['submitting', 'pending', 'unknown'].includes(command.result.state)
  const committed = command.result.state === 'committed' ? command.result.commandId : null
  useEffect(() => {
    if (!committed) return
    setConfirming(null)
    window.dispatchEvent(new Event('records-changed'))
  }, [committed])

  function run(button: RecordButton, row: RecordRow, confirmed: boolean) {
    void command.submit(`/api/v1/commands/${recordButtonAction}`, { ref: row.ref, buttonId: button.id, confirmed }, [
      { ref: row.ref, version: row.version },
      { ref: { appId: row.ref.appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: row.ref.entityId }, version: row.schemaVersion },
    ])
  }
  function choose(button: RecordButton, row: RecordRow) {
    command.reset()
    if (button.confirmation) setConfirming({ button, row })
    else run(button, row, false)
  }
  function close() {
    if (!busy) setConfirming(null)
  }

  return {
    busy, choose,
    feedback: <>
      {!confirming && <CommandFeedback {...command} />}
      <ViewSheet open={!!confirming} onClose={close} title={confirming ? `Confirm ${confirming.button.label}` : 'Confirm record update'}>
        {confirming && <>
          <p>Run {confirming.button.label} on {recordLabel(confirming.row, schema)}?</p>
          <div className="cr-actions">
            <button type="button" className="cr-button" disabled={busy} onClick={() => run(confirming.button, confirming.row, true)}>Confirm update</button>
            <button type="button" className="cr-button cr-button--quiet" disabled={busy} onClick={close}>Cancel</button>
          </div>
          <CommandFeedback {...command} />
        </>}
      </ViewSheet>
    </>,
  }
}
