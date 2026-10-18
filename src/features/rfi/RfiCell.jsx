import { useMemo, useState } from 'react'
import { Copy } from 'lucide-react'
import { RichSmartEditor } from '../smart-writing/RichSmartEditor.jsx'
import { RfiImage } from './RfiImage.jsx'
import { createEmptyRfiCell, RFI_INQUIRY_TEXT_SIZES } from '../../domain/rfiDocument.js'
import { getRfiImage } from '../../database/rfiRepository.js'
import { writeRfiCellClipboard } from './rfiCellCopy.js'

const TEXT_SIZE_STYLES = Object.freeze({ small: '0.88em', medium: '1em', large: '1.18em' })

export function RfiCell({ projectId, row, cellKey, title, cell, active, disabled = false, onActivate, onChange, onFlush, onPendingOperation, as = 'td', mobile = false }) {
  const value = useMemo(() => cell ?? createEmptyRfiCell(), [cell])
  const [copyStatus, setCopyStatus] = useState('')
  const copyCell = async () => {
    try {
      let ready
      await writeRfiCellClipboard(value, async (id) => {
        ready ??= onFlush?.()
        await ready
        return getRfiImage(id, projectId)
      })
      setCopyStatus('Cell copied')
    } catch (reason) { setCopyStatus(reason.message || 'Could not copy cell') }
  }
  const Cell = as
  return <Cell className={`rfi-cell${active ? ' is-editing' : ''}`} data-cell-key={`${row.id}:${cellKey}`} role={as === 'td' ? undefined : 'group'}>
    {mobile && <span className="rfi-mobile-cell-label">{title}</span>}
    <div className="rfi-cell-tools"><button type="button" className="rfi-cell-copy" aria-label={`Copy ${row.ref}, ${title} cell`} title="Copy cell" onClick={() => void copyCell()}><Copy size={13} aria-hidden="true" /></button><span className="visually-hidden" role="status">{copyStatus}</span></div>
    {active ? <div className="rfi-cell-editor">
       <RichSmartEditor key={`${row.id}:${cellKey}`} projectId={projectId} label={`${row.ref} ${title}`} cell={value} disabled={disabled} onChange={onChange} onFlush={onFlush} onPendingOperation={onPendingOperation} onEscape={() => onActivate(null)} />
    </div> : <div role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled} className="rfi-cell-read" aria-label={`Edit ${row.ref}, ${title}`} onFocus={() => { if (!disabled) onActivate(`${row.id}:${cellKey}`) }} onClick={() => { if (!disabled) onActivate(`${row.id}:${cellKey}`) }} onKeyDown={(event) => { if (!disabled && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onActivate(`${row.id}:${cellKey}`) } }}>
      <RfiBlocksView projectId={projectId} blocks={value.blocks} />
       {!value.blocks.length && cellKey !== 'response' && <span className="rfi-cell-placeholder">Click to add {title.toLocaleLowerCase()}</span>}
    </div>}
  </Cell>
}

export function RfiBlocksView({ projectId, blocks = [], print = false, onImageState }) {
  return <div className={`rfi-blocks${print ? ' rfi-print-blocks' : ''}`}>{blocks.map((block, index) => block.type === 'image'
    ? <div key={block.imageId} className="rfi-image-block" style={{ width: `${block.displayWidth}%` }}><RfiImage projectId={projectId} imageId={block.imageId} displayWidth={block.displayWidth} alignment={block.alignment ?? 'left'} annotations={block.annotations} onLoadState={onImageState} loading={print ? 'eager' : 'lazy'} /></div>
    : block.type === 'table' ? <RichTable key={`table-${index}`} rows={block.rows} displayWidth={block.displayWidth} />
      : <RichText key={`text-${index}`} document={block.richText} />)}</div>
}

function RichTable({ rows = [], displayWidth = 100 }) {
  return <table className="rfi-pasted-table" style={{ width: `${displayWidth}%` }}><tbody>{rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}><RichText document={cell} /></td>)}</tr>)}</tbody></table>
}

function RichText({ document }) {
  return <div className="rfi-rich-text">{(document?.content ?? []).map((paragraph, paragraphIndex) => <p key={paragraphIndex}>{(paragraph.content ?? []).map((node, index) => {
    let content = node.text ?? ''
    for (const mark of node.marks ?? []) {
      if (mark.type === 'bold') content = <strong>{content}</strong>
      else if (mark.type === 'italic') content = <em>{content}</em>
      else if (mark.type === 'underline') content = <u>{content}</u>
      else if (mark.type === 'color') content = <span style={{ color: mark.attrs.color }}>{content}</span>
      else if (mark.type === 'highlight') content = <mark style={{ backgroundColor: mark.attrs.color ?? mark.attrs.backgroundColor }}>{content}</mark>
      else if (mark.type === 'textSize' && RFI_INQUIRY_TEXT_SIZES.includes(mark.attrs?.size)) content = <span style={{ fontSize: TEXT_SIZE_STYLES[mark.attrs.size] }}>{content}</span>
    }
    return <span key={index}>{content}</span>
  })}</p>)}</div>
}
