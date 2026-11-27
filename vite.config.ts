import { defineConfig } from 'vite';

// Tauri serves the page from dist/ in builds and from this dev server in `tauri dev`.
export default defineConfig({
  root: 'src',
  publicDir: 'public',
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/agent/**'] } },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    // WebView2 is Chromium; macOS 11+ and WebKitGTK are Safari-class engines.
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari14',
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    chunkSizeWarningLimit: 1500,
  },
});
