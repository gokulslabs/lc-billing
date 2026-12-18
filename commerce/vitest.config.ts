import { defineConfig } from 'vitest/config'

// The upstream suite resets its own independent standalone database.
if (process.env.TEST_DATABASE_URL && /^\/lc_pilot/.test(new URL(process.env.TEST_DATABASE_URL).pathname)) {
  throw Error('Use a different disposable database for the standalone integration tests')
}
export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: process.env.LC_CATALOG_FIXTURES ? ['./api/test/assets.ts'] : [],
    include: ['api/test/*.test.ts'],
  },
})
