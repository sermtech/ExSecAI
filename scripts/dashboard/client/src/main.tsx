import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Self-hosted fonts (DESIGN-SYSTEM section 4; CROSS-04, 2026-10-27). The Google Fonts
// stylesheet in index.html was render-blocking: with that host hanging the shell did not
// paint for 40s, and offline it never loaded. These ship in the bundle; font-display: swap.
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/600.css'
import '@fontsource/inter/700.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/500.css'
import './index.css'
import App from './App.tsx'
import { installDehydrateGlobal } from './lib/dehydrate'
import { registerVoiceAssetWorker } from './lib/registerServiceWorker'

// Phase 0 of docs/plans/2026-07-31-page-agent-adoption.md: the ONE in-app dehydrator, reached
// by browser harnesses via window.__exsecaiDehydrate. Dynamic-imports the vendored dom_tree.js
// chunk lazily, on first call -- installing the global itself does not pull it into the entry
// bundle (see vite.config.ts's manualChunks comment on the vendor-excalidraw catch-all lesson;
// first-load-budget-gate.mjs is part of this phase's verification for exactly this reason).
installDehydrateGlobal()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// A8: cache the wake-word models, ORT wasm and Silero VAD model (public/sw.js). Prod + HTTPS only.
void registerVoiceAssetWorker()
