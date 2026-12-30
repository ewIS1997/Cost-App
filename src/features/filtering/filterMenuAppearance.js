export function filterMenuAppearance() {
  const shell = document.querySelector('.app-shell')
  const theme = ['theme-neon', 'theme-dark', 'theme-warm'].find((name) => shell?.classList.contains(name))
  const styles = shell ? window.getComputedStyle(shell) : null
  return {
    className: theme ? ` ${theme}` : '',
    style: { '--filter-font-scale': styles?.getPropertyValue('--app-font-scale').trim() || '1', fontFamily: styles?.fontFamily || 'inherit' },
  }
}
