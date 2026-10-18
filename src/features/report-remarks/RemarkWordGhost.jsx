/** Visual-only textarea mirror; the suffix is never included in the controlled value. */
export function RemarkWordGhost({ value, caret, ghost, layerRef }) {
  if (!ghost) return null
  const before = value.slice(0, caret)
  const after = value.slice(caret)
  return <div ref={layerRef} className="remark-ghost-layer" aria-hidden="true">
    <span>{before}</span><span className="remark-ghost-suffix">{ghost.suffix}</span><span>{after}</span>
  </div>
}
