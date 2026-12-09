// Throwaway build config used ONLY to SIZE a proposed chunking fix.
// It does not touch the real vite.config.ts and writes to a temp outDir.
// Difference from the real config: shared UI primitives (react-remove-scroll,
// aria-hidden and friends) are pinned to their own chunk so Rollup stops
// absorbing them into `vendor-excalidraw`, which is what makes the entry chunk
// statically import the 4.7 MB Excalidraw chunk.
import { defineConfig } from 'file:///C:/PROJECTS/exsecai/scripts/dashboard/client/node_modules/vite/dist/node/index.js'
import react from 'file:///C:/PROJECTS/exsecai/scripts/dashboard/client/node_modules/@vitejs/plugin-react/dist/index.js'
import tailwindcss from 'file:///C:/PROJECTS/exsecai/scripts/dashboard/client/node_modules/@tailwindcss/vite/dist/index.mjs'

const CLIENT = 'C:/PROJECTS/exsecai/scripts/dashboard/client'

const SHARED_UI = [
  'react-remove-scroll', 'react-remove-scroll-bar', 'react-style-singleton',
  'use-callback-ref', 'use-sidecar', 'aria-hidden', 'get-nonce', 'tslib',
]

export default defineConfig({
  root: CLIENT,
  plugins: [react(), tailwindcss()],
  define: { 'process.env.IS_PREACT': JSON.stringify('false') },
  build: {
    target: 'es2022',
    outDir: 'C:/PROJECTS/exsecai/test/manual/_perf_fixC',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          const n = id.replace(/\\/g, '/')
          if (n.includes('vite/preload-helper')) return 'vendor-ui'
          for (const p of SHARED_UI) {
            if (n.includes(`/node_modules/${p}/`)) return 'vendor-ui'
          }
          if (/\/node_modules\/(d3-|internmap\/|delaunator\/|robust-predicates\/)/.test(n)) return 'vendor-d3'
          if (n.includes('/node_modules/mermaid/') || n.includes('/node_modules/@mermaid-js/') || n.includes('/node_modules/dagre-d3-es/') || n.includes('/node_modules/cytoscape')) return 'vendor-mermaid'
          if (n.includes('/node_modules/@excalidraw/')) return 'vendor-excalidraw'
          if (n.includes('/node_modules/react-dom/') || n.includes('/node_modules/react/') || n.includes('/node_modules/scheduler/')) return 'vendor-react'
          if (n.includes('/node_modules/react-router')) return 'vendor-router'
          if (n.includes('/node_modules/@tanstack/')) return 'vendor-query'
          if (n.includes('/node_modules/lucide-react/')) return 'vendor-icons'
          if (n.includes('/node_modules/@monaco-editor/') || n.includes('/node_modules/monaco-editor/')) return 'vendor-monaco'
          if (n.includes('/node_modules/@uiw/')) return 'vendor-markdown'
        },
      },
    },
  },
})
