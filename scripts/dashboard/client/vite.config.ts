import { defineConfig, searchForWorkspaceRoot, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import fs from 'fs'
import path from 'path'
import { brotliCompress, gzip, constants as zc } from 'zlib'
import { promisify } from 'util'

/**
 * Small shared UI primitives that several vendors depend on. They are pinned to
 * their own chunk so Rollup stops absorbing them into `vendor-excalidraw` and
 * thereby making that 4.7 MB chunk a static dependency of the entry. See the
 * comment on manualChunks below for the full story.
 */
const SHARED_UI_PRIMITIVES = [
  'react-remove-scroll', 'react-remove-scroll-bar', 'react-style-singleton',
  'use-callback-ref', 'use-sidecar', 'aria-hidden', 'get-nonce', 'tslib',
]

// Self-host Excalidraw's hand-drawn fonts. Excalidraw otherwise fetches them from
// a CDN at runtime, which (a) breaks offline and (b) is blocked by our COEP
// require-corp header (cross-origin). We copy dist/prod/fonts -> public/
// excalidraw-assets/fonts and point window.EXCALIDRAW_ASSET_PATH at it (see
// ExcalidrawCanvas.tsx). Runs for both `vite` and `vite build`; idempotent --
// skips the ~14MB copy when the target already exists.
function excalidrawAssets() {
  return {
    name: 'excalidraw-assets',
    buildStart() {
      const src = path.resolve(__dirname, 'node_modules/@excalidraw/excalidraw/dist/prod/fonts')
      const dest = path.resolve(__dirname, 'public/excalidraw-assets/fonts')
      if (fs.existsSync(dest) || !fs.existsSync(src)) return
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.cpSync(src, dest, { recursive: true })
    },
  }
}

// Stamp each production build with an id, compiled into the bundle as
// __BUILD_ID__ AND written to dist/build-id.json, which the server pushes on the
// `build` stream topic. A tab whose id differs is running an older bundle and
// says so (src/lib/build-id.ts). The dev server compiles in 'dev', never stale.
function buildId(): Plugin {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  return {
    name: 'build-id',
    config(_config, env) {
      return { define: { __BUILD_ID__: JSON.stringify(env.command === 'build' ? id : 'dev') } }
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'build-id.json', source: JSON.stringify({ buildId: id }) })
    },
  }
}

// Pre-compress dist/assets at build time so the server sends .br/.gz files
// (server/lib/static-assets.js) instead of compressing every request.
const brotliAsync = promisify(brotliCompress)
const gzipAsync = promisify(gzip)
function precompressAssets(): Plugin {
  return {
    name: 'precompress-assets',
    apply: 'build',
    async writeBundle(options) {
      if (!options.dir) return
      const started = Date.now()
      const dir = path.join(options.dir, 'assets')
      let files = 0, raw = 0, br = 0
      const targets = (await fs.promises.readdir(dir))
        .filter((n) => /\.(js|mjs|css|wasm|svg|json)$/.test(n))
        .map((n) => path.join(dir, n))
      // The voice runtime and models copied from public/ (served by
      // server/lib/static-assets.js#makePrecompressedVoiceFiles: ort/, models/, the Silero file).
      for (const sub of ['ort', 'models']) {
        const base = path.join(options.dir, sub)
        for (const e of await fs.promises.readdir(base, { recursive: true, withFileTypes: true })) {
          if (e.isFile()) targets.push(path.join(e.parentPath, e.name))
        }
      }
      targets.push(path.join(options.dir, 'silero_vad_v5.onnx'))
      await Promise.all(targets.map(async (file) => {
        const buf = await fs.promises.readFile(file)
        if (buf.length < 1024) return
        // q11 on the 12 MB wasm + 4.8 MB excalidraw chunk added ~50 s to the build; q9 for files over 2 MB.
        const [b, g] = await Promise.all([
          brotliAsync(buf, { params: { [zc.BROTLI_PARAM_QUALITY]: buf.length > 2 * 1024 * 1024 ? 9 : 11, [zc.BROTLI_PARAM_SIZE_HINT]: buf.length } }),
          gzipAsync(buf, { level: 9 }),
        ])
        await Promise.all([fs.promises.writeFile(file + '.br', b), fs.promises.writeFile(file + '.gz', g)])
        files++; raw += buf.length; br += b.length
      }))
      console.log(`precompress-assets: ${files} files, ${(raw / 1024).toFixed(0)} KB raw, ${(br / 1024).toFixed(0)} KB br, ${((Date.now() - started) / 1000).toFixed(1)}s`)
    },
  }
}

// Optional HTTPS: auto-detect SSL certs in project root ssl/ directory
const sslKeyPath = path.resolve(__dirname, '../../../ssl/server.key')
const sslCertPath = path.resolve(__dirname, '../../../ssl/server.crt')
const hasSSL = fs.existsSync(sslKeyPath) && fs.existsSync(sslCertPath)
const httpPort = Number(process.env.PORT || 3001)
const httpsPort = Number(process.env.HTTPS_PORT || (httpPort + 1))
// 127.0.0.1, never the name "localhost": Node resolves localhost to ::1 first, the
// dashboard listens on IPv4 only, and a dev server bound to ::1 is unreachable from a
// tool that dials 127.0.0.1 (both bit us on 2026-10-25). Root AGENTS.md "Loopback".
const backendUrl = hasSSL ? `https://127.0.0.1:${httpsPort}` : `http://127.0.0.1:${httpPort}`

export default defineConfig({
  plugins: [react(), tailwindcss(), excalidrawAssets(), buildId(), precompressAssets()],
  worker: {
    format: 'es',
  },
  // Excalidraw reads process.env.IS_PREACT at runtime to pick its React vs Preact
  // build; Vite does not define process.env in the browser, so an undefined
  // reference throws. We use React, so pin it to 'false'.
  define: {
    'process.env.IS_PREACT': JSON.stringify('false'),
  },
  build: {
    // Excalidraw's ESM bundle uses "arbitrary module namespace identifier names",
    // unsupported by Vite's default browser target -> raise to es2022.
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          // MUST COME FIRST, and the reason is not obvious.
          //
          // `vendor-excalidraw` had become a catch-all: 478 of its 586 modules
          // were not Excalidraw at all, because Rollup absorbs shared
          // dependencies into whichever chunk first reaches them. The entry
          // then needed three symbols out of that pile -- one of them Vite's
          // OWN __vitePreload helper -- which made the whole 4732 KB chunk a
          // STATIC import of the entry. index.html modulepreloaded it, so every
          // first load pulled 4.7 MB of a drawing library before first paint,
          // plus its 142 KB render-blocking stylesheet.
          //
          // Pinning the preload helper and these shared UI primitives to their
          // own chunk removes that static edge. Measured: critical-path JS
          // 7486 -> 2626 KB, Fast-3G first contentful paint 37.9s -> 14.1s.
          // Excalidraw is still emitted and still lazily imported by
          // ExcalidrawCanvas / WorkspaceDrawPanel; it is simply no longer on
          // the path to the first pixel.
          if (id.includes('vite/preload-helper')) {
            return 'vendor-ui';
          }
          if (SHARED_UI_PRIMITIVES.some(pkg => id.includes(`/node_modules/${pkg}/`))) {
            return 'vendor-ui';
          }
          // Excalidraw (heavy; lazy-loaded) isolated so it never bloats first paint.
          if (id.includes('/node_modules/@excalidraw/')) {
            return 'vendor-excalidraw';
          }
          // React core (react + react-dom + scheduler)
          if (id.includes('/node_modules/react-dom/') || id.includes('/node_modules/react/') || id.includes('/node_modules/scheduler/')) {
            return 'vendor-react';
          }
          // React Router
          if (id.includes('/node_modules/react-router')) {
            return 'vendor-router';
          }
          // TanStack React Query
          if (id.includes('/node_modules/@tanstack/')) {
            return 'vendor-query';
          }
          // Lucide icons
          if (id.includes('/node_modules/lucide-react/')) {
            return 'vendor-icons';
          }
          // Monaco editor
          if (id.includes('/node_modules/@monaco-editor/') || id.includes('/node_modules/monaco-editor/')) {
            return 'vendor-monaco';
          }
          // xterm terminal (lazy-loaded by the terminal panels)
          if (id.includes('/node_modules/@xterm/')) {
            return 'vendor-xterm';
          }
          // Markdown editor
          if (id.includes('/node_modules/@uiw/')) {
            return 'vendor-markdown';
          }
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    // Tests import the automation node catalog with ?raw from outside this client
    // folder (scripts/automation/schema). Vite 7.3.8 denies such reads unless the
    // folder is allowed; allow only that folder beside the default root.
    fs: {
      allow: [searchForWorkspaceRoot(process.cwd()), path.resolve(__dirname, '../../automation/schema')],
    },
    https: hasSSL ? { key: fs.readFileSync(sslKeyPath), cert: fs.readFileSync(sslCertPath) } : undefined,
    headers: {
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Opener-Policy': 'same-origin',
    },
    proxy: {
      '/api': { target: backendUrl, secure: false },
      '/ws': { target: backendUrl, ws: true, secure: false },
    },
  },
  optimizeDeps: {
    // Same es2022 requirement as the build target, for dev pre-bundling.
    esbuildOptions: { target: 'es2022' },
    // @sherpaw/kws locates its worker and kws.wasm with new URL(..., import.meta.url);
    // pre-bundling breaks those URLs on Vite 7 (the package README requires this).
    exclude: ['@sherpaw/kws'],
  },
  // The sherpa wake model pack (public/models/kws-zh-en/preload.data) is an
  // Emscripten data file; listing it lets the real-WASM test import it with ?inline.
  assetsInclude: ['**/*.data'],
})
