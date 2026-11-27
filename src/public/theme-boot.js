// Runs before first paint so the page never flashes the wrong theme.
// Amber passes the saved setting in window.__AMBER_THEME__ ('system' | 'light' | 'dark').
(function () {
  var t = window.__AMBER_THEME__;
  document.documentElement.dataset.theme =
    t === 'light' || t === 'dark' ? t : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
})();
