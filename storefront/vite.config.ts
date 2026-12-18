import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: 'compressed-static-assets',
    apply: 'build',
    // Vite finalizes preload references after generateBundle.
    writeBundle({dir}, bundle) {
      if (!dir) return
      for (const asset of Object.values(bundle)) {
        if (!/\.(css|js)$/.test(asset.fileName)) continue
        const source = asset.type === 'chunk' ? asset.code : asset.source
        writeFileSync(join(dir,asset.fileName + '.gz'), gzipSync(source, {level: 9}))
      }
    },
  }],
  server: { proxy: { '/api/v1': 'http://127.0.0.1:3001' } },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.endsWith('/three/build/three.core.js')) return 'three-core'
        },
      },
    },
  },
})
