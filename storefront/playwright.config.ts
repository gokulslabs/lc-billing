import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'browser',
  workers: 1,
  timeout: 60000,
  use: {
    baseURL: 'http://127.0.0.1:54891',
    channel: process.env.PLAYWRIGHT_CHANNEL,
    actionTimeout: 10000,
    reducedMotion: 'reduce',
  },
  webServer: {
    command: 'node browser/server.mjs',
    url: 'http://127.0.0.1:54891/api/v1/ready',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
})
