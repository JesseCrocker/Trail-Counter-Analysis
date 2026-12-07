/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/**
 * Content-Security-Policy for the production build only (SPEC §1.2). Dev mode needs
 * websocket/eval for HMR, so the policy is injected at build time. `connect-src 'none'`
 * guarantees the page cannot send data anywhere. It does not reach the module worker
 * (src/engine/client.ts): a worker loaded from a URL takes its CSP from its own response
 * headers, and GitHub Pages sends none. There the code and the E2E request check are the guard.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'none'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

function cspPlugin(): Plugin {
  return {
    name: 'inject-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
      )
    },
  }
}

// Relative base so the static build works from any sub-path. Production is served from the root of
// https://trailcount.net (GitHub Pages, see .github/workflows/deploy.yml); './' works there too.
export default defineConfig({
  base: './',
  plugins: [react(), cspPlugin()],
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    // No source maps in the deployed build (smaller upload; the code is open source anyway).
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
  },
  test: {
    include: ['src/**/*.test.ts', 'tests/unit/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20_000,
  },
})
