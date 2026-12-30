export function ToolLabel({ children }) {
  return <span className="expanding-tool-label" aria-hidden="true"><span>{children}</span></span>
}

export function ExpandingToolButton({ label, children, className = '', ref, ...props }) {
  return <button type="button" {...props} ref={ref} aria-label={label} className={`tool-button expanding-tool-button ${className}`}>
    {children}
    <ToolLabel>{label}</ToolLabel>
  </button>
}
