import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import pkg from './package.json' with { type: 'json' }
import { mongoshEditorPlugin } from './scripts/mongosh-editor-types.mjs'

export default defineConfig({
  root: 'src/renderer',
  optimizeDeps: {
    entries: ['src/**/*.{ts,tsx}']
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __WEB__: 'false'
  },
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer/src'),
      '@shared': resolve('src/shared'),
      // shadcn convention: '@' points at the renderer source root, mirrored
      // in tsconfig.web.json#paths so generated components resolve '@/...'.
      '@': resolve('src/renderer/src')
    }
  },
  plugins: [react(), tailwindcss(), mongoshEditorPlugin()],
  worker: { plugins: () => [mongoshEditorPlugin()] },
  build: {
    rollupOptions: {
      input: { index: resolve(import.meta.dirname, 'src/renderer/index.html') }
    }
  }
})
