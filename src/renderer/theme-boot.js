// Runs before first paint so the page never flashes the wrong theme.
// The main process sets nativeTheme from the saved setting, so this media query
// already reflects the user's choice (or the OS theme when set to "System").
document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
