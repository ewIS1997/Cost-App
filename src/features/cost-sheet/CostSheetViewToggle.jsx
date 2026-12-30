import { useState } from 'react'
import { Modal } from '../../components/Modal.jsx'
import { COST_SHEET_VIEW_MODES } from '../../domain/costSheetReportingSettings.js'
import './costSheetReporting.css'

export function CostSheetViewToggle({ mode, onSwitch, onReset, canReset }) {
  const [confirm, setConfirm] = useState(false)
  return <div className="report-view-toggle" role="group" aria-label="Cost Sheet view">
    {Object.values(COST_SHEET_VIEW_MODES).map((value) => <button type="button" key={value} aria-pressed={mode === value} onClick={() => onSwitch(value)}>{value === 'engineering' ? 'Engineering' : 'Management'}</button>)}
    {canReset && <button type="button" title="Reset all reporting settings" aria-label="Reset all reporting settings" onClick={() => setConfirm(true)}>↺</button>}
    {confirm && <Modal title="Reset all reporting settings?" onClose={() => setConfirm(false)}>
      <p className="modal-body">Reset all customized reporting names, units and quantity methods for this project? Existing resource groups and engineering calculations will be preserved.</p>
      <div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setConfirm(false)}>Cancel</button><button type="button" className="primary-button" onClick={() => { setConfirm(false); onReset() }}>Reset all</button></div>
    </Modal>}
  </div>
}
