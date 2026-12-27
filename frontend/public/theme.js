// Apply the saved preference before the first paint.
try {
  // Keep the preference from before the rename until the next manual choice.
  const theme = localStorage.getItem('retro-boardr.theme') ?? localStorage.getItem('retro-bordr.theme')
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme
} catch {
  // The system palette still works when storage is disabled.
}
