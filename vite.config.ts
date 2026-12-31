import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

/** The demo build is a static page: the whole bank runs inside the browser tab. */
export default defineConfig(({ mode, command }) => ({
  root: mode === 'test' ? '.' : 'web',
  base: './',
  define: { __DEMO__: JSON.stringify(mode === 'demo') },
  plugins: [react(), {
    name: 'demo-csp',
    transformIndexHtml: () => mode === 'demo' && command === 'build' ? [{
      tag: 'meta', injectTo: 'head-prepend' as const,
      attrs: { 'http-equiv': 'Content-Security-Policy', content: "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'" },
    }] : [],
  }],
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2023' },
  server: { proxy: { '/api': 'http://localhost:8080' } },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 30_000, hookTimeout: 60_000 },
}))
