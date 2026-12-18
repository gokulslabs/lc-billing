import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  publicDir: false,
  base: '/online-desk/',
  build: {
    outDir: '../public/online-desk',
    emptyOutDir: true,
    target: 'es2022',
    lib: { entry: 'src/billing.tsx', formats: ['es'], fileName: () => 'desk.js' },
  },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
})
